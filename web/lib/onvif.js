'use strict';
// Cliente ONVIF minimo (SOAP sobre HTTP, sem dependencias npm) para as cameras
// Yoosee, que nao falam DVRIP. O mesmo "modo NVR/ONVIF" que libera o RTSP
// (/onvif1) tambem publica o servico de dispositivo -- so nao ha padrao para a
// porta, entao aqui ela e descoberta.
// Suporta: mover (ContinuousMove/Stop), presets e reiniciar.
const http = require('http');
const net = require('net');
const crypto = require('crypto');

// Portas/caminhos usados por estas cameras (a Yoosee costuma responder na 5000).
const PORTS = [5000, 8899, 80, 8080, 2020, 8000];
const DEVICE_PATHS = ['/onvif/device_service', '/onvif/device', '/onvif/Device'];

const ENV_OPEN = '<?xml version="1.0" encoding="UTF-8"?>' +
  '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"' +
  ' xmlns:tds="http://www.onvif.org/ver10/device/wsdl"' +
  ' xmlns:trt="http://www.onvif.org/ver10/media/wsdl"' +
  ' xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl"' +
  ' xmlns:tt="http://www.onvif.org/ver10/schema">';

// ---- XML na marra (as respostas destas cameras sao planas e previsiveis) -----
const esc = s => String(s).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
const rx = (name, flags) => new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${name}>`, flags);
const tag = (xml, name) => { const m = rx(name).exec(xml || ''); return m ? m[1].trim() : null; };
const attrOf = (xml, name, attr) => {
  const m = new RegExp(`<(?:\\w+:)?${name}\\b[^>]*\\b${attr}="([^"]*)"`).exec(xml || '');
  return m ? m[1] : null;
};

const httpError = (status, msg) => Object.assign(new Error(msg), { status });

function post(url, xml, timeoutMs) {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/soap+xml; charset=utf-8', 'Content-Length': Buffer.byteLength(xml) }
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', d => { body += d; if (body.length > 512e3) req.destroy(); });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('onvif: sem resposta')));
    req.on('error', reject);
    req.end(xml);
  });
}

// A porta esta aberta? (usado para nao gastar segundos falando SOAP no vazio)
function tcpOpen(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (ok) => { sock.destroy(); resolve(ok); };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

class OnvifClient {
  constructor({ ip, user, pass, timeoutMs = 5000 }) {
    Object.assign(this, { ip, user, pass, timeoutMs });
    this.device = null;   // URL do device service
    this.media = null;
    this.ptz = null;
    this.profile = null;  // token do perfil de midia
    this.skewMs = 0;      // relogio da camera - relogio do PC
  }

  // Cabecalho WS-Security (UsernameToken + PasswordDigest). O Created usa o
  // relogio da propria camera: varias recusam a senha se a hora nao bate.
  _security() {
    if (!this.user) return '';
    const nonce = crypto.randomBytes(16);
    const created = new Date(Date.now() + this.skewMs).toISOString().replace(/\.(\d{3})Z$/, '.$1Z');
    const digest = crypto.createHash('sha1')
      .update(Buffer.concat([nonce, Buffer.from(created, 'utf8'), Buffer.from(String(this.pass || ''), 'utf8')]))
      .digest('base64');
    return '<s:Header><Security s:mustUnderstand="1"' +
      ' xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">' +
      `<UsernameToken><Username>${esc(this.user)}</Username>` +
      `<Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password>` +
      `<Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonce.toString('base64')}</Nonce>` +
      `<Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created>` +
      '</UsernameToken></Security></s:Header>';
  }

  async _call(url, body, { auth = true, timeoutMs } = {}) {
    const xml = ENV_OPEN + (auth ? this._security() : '') + '<s:Body>' + body + '</s:Body></s:Envelope>';
    const r = await post(url, xml, timeoutMs || this.timeoutMs);
    if (r.status >= 400 || /:Fault[ >]/.test(r.body)) {
      const reason = String(tag(r.body, 'Text') || tag(r.body, 'faultstring') || `HTTP ${r.status}`).slice(0, 120);
      // Senha errada costuma vir como fault com HTTP 200; vale dizer isso ao painel.
      // Nunca como 401: esse status quer dizer "a sessao do painel caiu" e
      // mandaria o usuario para a tela de login por causa da senha da camera.
      const auth = r.status === 401 || /not\s*authorized|NotAuthorized|authentication/i.test(reason);
      throw httpError(502, auth ? 'onvif: usuario ou senha do modo NVR/ONVIF nao conferem' : `onvif: ${reason}`);
    }
    return r.body;
  }

  // Estas cameras costumam anunciar o XAddr com outro host (0.0.0.0, IP antigo):
  // vale a porta e o caminho, o endereco e sempre o da camera.
  _fix(xaddr) {
    try {
      const u = new URL(xaddr);
      return `http://${this.ip}:${u.port || 80}${u.pathname}${u.search}`;
    } catch (_) { return null; }
  }

  // Acha o device service. Primeiro descobre quais portas estao abertas (em
  // paralelo, para uma camera fora do ar responder em ~1 s em vez de 20) e so
  // depois fala SOAP. GetSystemDateAndTime dispensa autenticacao: serve de sonda
  // e ja da o desvio do relogio.
  async _findDevice() {
    const open = (await Promise.all(PORTS.map(p => tcpOpen(this.ip, p, 1200).then(ok => ok ? p : null))))
      .filter(p => p !== null);
    for (const port of open) {
      for (const p of DEVICE_PATHS) {
        const url = `http://${this.ip}:${port}${p}`;
        let body;
        try { body = await this._call(url, '<tds:GetSystemDateAndTime/>', { auth: false, timeoutMs: 2500 }); }
        catch (_) { continue; }
        if (!/SystemDateAndTime|DateTime/.test(body)) continue;
        this.device = url;
        this._readClock(body);
        return url;
      }
    }
    throw httpError(502, open.length
      ? 'onvif: a camera respondeu mas nao fala ONVIF (ligue o modo NVR/ONVIF no app)'
      : 'onvif: a camera nao respondeu (esta ligada e na rede?)');
  }

  _readClock(body) {
    const utc = tag(body, 'UTCDateTime');
    if (!utc) return;
    const d = tag(utc, 'Date'), t = tag(utc, 'Time');
    const n = (x, f) => Number(tag(x, f));
    if (!d || !t) return;
    const ms = Date.UTC(n(d, 'Year'), n(d, 'Month') - 1, n(d, 'Day'), n(t, 'Hour'), n(t, 'Minute'), n(t, 'Second'));
    if (Number.isFinite(ms)) this.skewMs = ms - Date.now();
  }

  // Descobre midia e PTZ. GetCapabilities e o caminho classico; firmwares novos
  // so implementam GetServices.
  async _findServices() {
    try {
      const caps = await this._call(this.device, '<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>');
      this.media = this._fix(tag(tag(caps, 'Media'), 'XAddr'));
      this.ptz = this._fix(tag(tag(caps, 'PTZ'), 'XAddr'));
    } catch (_) { /* tenta GetServices abaixo */ }
    if (this.media && this.ptz) return;
    const svc = await this._call(this.device, '<tds:GetServices><tds:IncludeCapability>false</tds:IncludeCapability></tds:GetServices>');
    for (const m of svc.matchAll(rx('Service', 'g'))) {
      const ns = tag(m[1], 'Namespace') || '';
      const addr = this._fix(tag(m[1], 'XAddr'));
      if (!addr) continue;
      if (/\/media\/wsdl/.test(ns) && !this.media) this.media = addr;
      if (/\/ptz\/wsdl/.test(ns)) this.ptz = addr;
    }
  }

  async connect() {
    if (this.profile) return this;
    await this._findDevice();
    await this._findServices();
    if (!this.media) throw httpError(502, 'onvif: a camera nao publica o servico de midia');
    const profiles = await this._call(this.media, '<trt:GetProfiles/>');
    this.profile = attrOf(profiles, 'Profiles', 'token');
    if (!this.profile) throw httpError(502, 'onvif: a camera nao tem perfil de midia');
    return this;
  }

  // Tem motor de movimento? (perfil sem PTZ = camera fixa)
  async hasPtz() {
    if (!this.ptz) return false;
    try {
      const r = await this._call(this.ptz, `<tptz:GetConfigurations/>`);
      return /PTZConfiguration/.test(r);
    } catch (_) { return false; }
  }

  _ptzUrl() {
    if (!this.ptz) throw httpError(400, 'esta camera nao tem movimento (PTZ)');
    return this.ptz;
  }

  // x/y/z entre -1 e 1 (x = girar, y = inclinar, z = zoom).
  move({ x = 0, y = 0, z = 0 } = {}) {
    const v = (x || y)
      ? `<tt:PanTilt x="${x.toFixed(2)}" y="${y.toFixed(2)}"/>` : '';
    const zoom = z ? `<tt:Zoom x="${z.toFixed(2)}"/>` : '';
    return this._call(this._ptzUrl(),
      `<tptz:ContinuousMove><tptz:ProfileToken>${esc(this.profile)}</tptz:ProfileToken>` +
      `<tptz:Velocity>${v}${zoom}</tptz:Velocity></tptz:ContinuousMove>`);
  }

  stop() {
    return this._call(this._ptzUrl(),
      `<tptz:Stop><tptz:ProfileToken>${esc(this.profile)}</tptz:ProfileToken>` +
      '<tptz:PanTilt>true</tptz:PanTilt><tptz:Zoom>true</tptz:Zoom></tptz:Stop>');
  }

  gotoPreset(n) {
    return this._call(this._ptzUrl(),
      `<tptz:GotoPreset><tptz:ProfileToken>${esc(this.profile)}</tptz:ProfileToken>` +
      `<tptz:PresetToken>${esc(n)}</tptz:PresetToken></tptz:GotoPreset>`);
  }

  setPreset(n) {
    return this._call(this._ptzUrl(),
      `<tptz:SetPreset><tptz:ProfileToken>${esc(this.profile)}</tptz:ProfileToken>` +
      `<tptz:PresetName>preset${esc(n)}</tptz:PresetName>` +
      `<tptz:PresetToken>${esc(n)}</tptz:PresetToken></tptz:SetPreset>`);
  }

  clearPreset(n) {
    return this._call(this._ptzUrl(),
      `<tptz:RemovePreset><tptz:ProfileToken>${esc(this.profile)}</tptz:ProfileToken>` +
      `<tptz:PresetToken>${esc(n)}</tptz:PresetToken></tptz:RemovePreset>`);
  }

  async reboot() {
    await this._call(this.device, '<tds:SystemReboot/>').catch(() => {});
    this.profile = null; // forca redescobrir quando voltar
  }

  close() { this.profile = null; }
}

module.exports = { OnvifClient };
