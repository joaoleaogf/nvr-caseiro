'use strict';
// Cliente minimo do protocolo DVRIP/Sofia (Xiongmai/XMeye/iCSee, porta 34567).
// Login, leitura/escrita de configuracao, PTZ e conversa (talk) para o alto-falante.
// Referencias: go2rtc pkg/dvrip e python-dvr.
const net = require('net');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const CMD = {
  LOGIN: 1000, KEEPALIVE: 1006, SYSINFO: 1020, CONFIG_SET: 1040, CONFIG_GET: 1042,
  ABILITY: 1360, PTZ: 1400, TALK_START: 1430, TALK_DATA: 1432, TALK_CLAIM: 1434, MACHINE: 1450,
  // Alarmes: GUARD liga o envio; a camera passa a empurrar ALARM_INFO sozinha,
  // sem ninguem perguntar, ate UNGUARD ou a conexao cair.
  GUARD: 1500, UNGUARD: 1502, ALARM_INFO: 1504
};
const OK = new Set([100, 515]);
const TALK_CHUNK = 320; // 40 ms de G.711 a 8 kHz

// Hash de senha "Sofia": md5 dobrado em 8 caracteres alfanumericos.
function sofiaHash(pass) {
  const h = crypto.createHash('md5').update(String(pass || '')).digest();
  let s = '';
  for (let i = 0; i < 8; i++) {
    const n = (h[2 * i] + h[2 * i + 1]) % 62;
    s += String.fromCharCode(n < 10 ? 48 + n : n < 36 ? 55 + n : 61 + n);
  }
  return s;
}

class DvripClient extends EventEmitter {
  constructor({ ip, port = 34567, user, pass, timeoutMs = 5000 }) {
    super();
    Object.assign(this, { ip, port, user, pass, timeoutMs });
    this.sock = null;
    this.session = 0;
    this.seq = 0;
    this.buf = Buffer.alloc(0);
    this.pending = new Map(); // codigo da resposta -> fila de { resolve, reject, timer }
    this.keepalive = null;
  }

  get sessionId() { return '0x' + this.session.toString(16).toUpperCase().padStart(8, '0'); }

  async connect() {
    await new Promise((resolve, reject) => {
      const sock = net.connect(this.port, this.ip);
      const fail = (e) => { sock.destroy(); reject(e); };
      sock.setTimeout(this.timeoutMs, () => fail(new Error('dvrip: timeout ao conectar')));
      sock.once('error', fail);
      sock.once('connect', () => {
        sock.setTimeout(0);
        sock.removeListener('error', fail);
        this.sock = sock;
        sock.on('data', d => this._onData(d));
        sock.on('error', e => this.emit('error', e));
        sock.on('close', () => this._onClose());
        resolve();
      });
    });
    const r = await this.request(CMD.LOGIN, {
      EncryptType: 'MD5', LoginType: 'DVRIP-Web', PassWord: sofiaHash(this.pass), UserName: this.user
    }, false);
    if (!OK.has(r.Ret)) { this.close(); throw new Error(`dvrip: login recusado (Ret=${r.Ret})`); }
    const interval = Math.max(5, Number(r.AliveInterval) || 20) * 1000;
    this.keepalive = setInterval(() => {
      this.request(CMD.KEEPALIVE, { Name: 'KeepAlive' }).catch(() => this.close());
    }, interval);
    if (this.keepalive.unref) this.keepalive.unref();
    return r;
  }

  close() {
    clearInterval(this.keepalive);
    if (this.sock) { this.sock.destroy(); this.sock = null; }
  }

  _onClose() {
    clearInterval(this.keepalive);
    for (const queue of this.pending.values()) {
      for (const p of queue) { clearTimeout(p.timer); p.reject(new Error('dvrip: conexao fechada')); }
    }
    this.pending.clear();
    this.sock = null;
    this.emit('close');
  }

  _write(code, payload) {
    if (!this.sock) throw new Error('dvrip: desconectado');
    const head = Buffer.alloc(20);
    head[0] = 0xff;
    head.writeUInt32LE(this.session, 4);
    head.writeUInt32LE(this.seq++, 8);
    head.writeUInt16LE(code, 14);
    head.writeUInt32LE(payload.length, 16);
    this.sock.write(Buffer.concat([head, payload]));
  }

  // Envia um comando JSON e espera a resposta (codigo + 1).
  request(code, obj, withSession = true) {
    const body = withSession ? Object.assign({ SessionID: this.sessionId }, obj) : obj;
    return new Promise((resolve, reject) => {
      const key = code + 1;
      const entry = { resolve, reject, timer: null };
      entry.timer = setTimeout(() => {
        const q = this.pending.get(key) || [];
        const i = q.indexOf(entry); if (i >= 0) q.splice(i, 1);
        reject(new Error(`dvrip: sem resposta ao comando ${code}`));
      }, this.timeoutMs);
      if (!this.pending.has(key)) this.pending.set(key, []);
      this.pending.get(key).push(entry);
      try { this._write(code, Buffer.from(JSON.stringify(body) + '\n\0')); }
      catch (e) { clearTimeout(entry.timer); this.pending.get(key).pop(); reject(e); }
    });
  }

  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 20) {
      const len = this.buf.readUInt32LE(16);
      if (this.buf.length < 20 + len) return;
      const code = this.buf.readUInt16LE(14);
      if (code === CMD.LOGIN + 1) this.session = this.buf.readUInt32LE(4);
      const payload = this.buf.subarray(20, 20 + len);
      this.buf = this.buf.subarray(20 + len);
      const queue = this.pending.get(code);
      if (!queue || !queue.length) {
        if (code === CMD.ALARM_INFO) this._onAlarm(payload);
        else this.emit('message', code, payload);
        continue;
      }
      const p = queue.shift();
      clearTimeout(p.timer);
      try { p.resolve(JSON.parse(payload.toString('utf8').replace(/[\0\n\r]+$/, ''))); }
      catch (_) { p.reject(new Error(`dvrip: resposta invalida ao comando ${code - 1}`)); }
    }
  }

  async _checked(code, obj) {
    const r = await this.request(code, obj);
    if (!OK.has(r.Ret)) throw new Error(`dvrip: ${obj.Name} falhou (Ret=${r.Ret})`);
    return r;
  }

  // A camera manda {"AlarmInfo":{"Channel":0,"Event":"HumanDetection",
  // "StartTime":"2026-09-18 14:02:11","Status":"Start"}}. Status alterna
  // Start/Stop: um humano parado no quadro rende varios Start seguidos, entao
  // quem consome precisa juntar (ver lib/events.js).
  _onAlarm(payload) {
    let obj;
    try { obj = JSON.parse(payload.toString('utf8').replace(/[\0\n\r]+$/, '')); }
    catch (_) { return; }
    const a = obj && obj.AlarmInfo;
    if (!a) return;
    this.emit('alarm', {
      event: String(a.Event || ''),
      status: String(a.Status || 'Start'),
      channel: Number(a.Channel) || 0,
      startTime: a.StartTime || null
    });
  }

  // Liga/desliga o empurrao de alarmes nesta conexao.
  async guard() { return this._checked(CMD.GUARD, { Name: 'Guard' }); }
  async unguard() { return this.request(CMD.UNGUARD, { Name: 'Unguard' }).catch(() => {}); }

  async getConfig(name) { return (await this._checked(CMD.CONFIG_GET, { Name: name }))[name]; }
  async setConfig(name, value) { return this._checked(CMD.CONFIG_SET, { Name: name, [name]: value }); }
  async getAbility(name) { return (await this._checked(CMD.ABILITY, { Name: name }))[name]; }
  async systemInfo() { return (await this._checked(CMD.SYSINFO, { Name: 'SystemInfo' })).SystemInfo; }

  // Reinicia a camera (a resposta pode nao chegar antes de a conexao cair).
  async reboot() {
    await this.request(CMD.MACHINE, { Name: 'OPMachine', OPMachine: { Action: 'Reboot' } }).catch(() => {});
    this.close();
  }

  // PTZ: command = DirectionUp/Down/Left/Right, ZoomTile/ZoomWide, GotoPreset, SetPreset...
  // Movimento continua ate um novo comando com preset -1 (parar).
  ptz(command, { preset = 65535, step = 5, channel = 0 } = {}) {
    return this._checked(CMD.PTZ, {
      Name: 'OPPTZControl',
      OPPTZControl: {
        Command: command,
        Parameter: {
          AUX: { Number: 0, Status: 'On' }, Channel: channel, MenuOpts: 'Enter',
          POINT: { bottom: 0, left: 0, right: 0, top: 0 },
          Pattern: 'SetBegin', Preset: preset, Step: step, Tour: 0
        }
      }
    });
  }

  // Abre o canal de conversa. Depois disso, sendTalk() com G.711 A-law 8 kHz.
  async startTalk() {
    const talk = (Action) => ({ Name: 'OPTalk', OPTalk: { Action, AudioFormat: { EncodeType: 'G711_ALAW' } } });
    await this._checked(CMD.TALK_CLAIM, talk('Claim'));
    this._write(CMD.TALK_START, Buffer.from(JSON.stringify(Object.assign({ SessionID: this.sessionId }, talk('Start'))) + '\n\0'));
    this.talkRest = Buffer.alloc(0);
  }

  sendTalk(alaw) {
    let data = Buffer.concat([this.talkRest || Buffer.alloc(0), alaw]);
    while (data.length >= TALK_CHUNK) {
      const head = Buffer.from([0x00, 0x00, 0x01, 0xfa, 14, 2, 0, 0]); // 14 = PCMA, 2 = 8000 Hz
      head.writeUInt16LE(TALK_CHUNK, 6);
      this._write(CMD.TALK_DATA, Buffer.concat([head, data.subarray(0, TALK_CHUNK)]));
      data = data.subarray(TALK_CHUNK);
    }
    this.talkRest = data;
  }
}

// Tabela linear (14 bits) -> A-law, igual a do ffmpeg (arredonda ao nivel mais proximo).
const ALAW_TABLE = (() => {
  const decode = (a) => {
    a ^= 0x55;
    const seg = (a & 0x70) >> 4;
    let t = a & 0x0f;
    t = seg ? (t + t + 1 + 32) << (seg + 2) : (t + t + 1) << 3;
    return (a & 0x80) ? t : -t;
  };
  const mask = 0xd5;
  const table = new Uint8Array(16384);
  let j = 1;
  table[8192] = mask;
  for (let i = 0; i < 127; i++) {
    const v = (decode(i ^ mask) + decode((i + 1) ^ mask) + 4) >> 3;
    for (; j < v; j++) { table[8192 - j] = i ^ (mask ^ 0x80); table[8192 + j] = i ^ mask; }
  }
  for (; j < 8192; j++) { table[8192 - j] = 127 ^ (mask ^ 0x80); table[8192 + j] = 127 ^ mask; }
  table[0] = table[1];
  return table;
})();

// PCM 16 bits little-endian -> G.711 A-law.
function pcm16ToAlaw(pcm) {
  const out = Buffer.alloc(pcm.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = ALAW_TABLE[(pcm.readInt16LE(i * 2) + 32768) >> 2];
  return out;
}

module.exports = { DvripClient, sofiaHash, pcm16ToAlaw, CMD };
