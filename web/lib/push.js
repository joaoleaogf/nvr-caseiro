'use strict';
// Notificacao no celular (Web Push), sem biblioteca nenhuma.
//
// O painel vira app na tela de inicio e recebe aviso mesmo fechado. Isso exige
// tres coisas que o `crypto` do Node ja faz, so que ninguem costuma juntar:
//
//   VAPID (RFC 8292)  - um JWT ES256 que prova ao servico de push (Apple, Google)
//                       que o aviso saiu de quem diz ter saido.
//   aes128gcm (RFC 8291) - o conteudo e cifrado para a chave do aparelho: nem a
//                       Apple nem o Google leem "pessoa no portao".
//   RFC 8030          - o POST em si, com TTL e urgencia.
//
// Vale o trabalho: a alternativa era mais uma dependencia nativa num servidor que
// grava 24/7, ou jogar os avisos num bot de terceiro.
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');
const { URL } = require('url');

const b64u = (b) => Buffer.from(b).toString('base64url');
const deB64u = (s) => Buffer.from(String(s || ''), 'base64url');
const CURVA = 'prime256v1';
const TTL_JWT = 12 * 3600;      // o padrao permite ate 24 h
const TTL_AVISO = 6 * 3600;     // o servico guarda por este tempo se o aparelho estiver off

// --- criptografia ----------------------------------------------------------
const hmac = (chave, dados) => crypto.createHmac('sha256', chave).update(dados).digest();
// HKDF com saida curta (uma rodada basta para 16/12/32 bytes).
const hkdf = (salt, ikm, info, tam) => hmac(hmac(salt, ikm), Buffer.concat([info, Buffer.from([1])])).subarray(0, tam);
const rotulo = (txt) => Buffer.concat([Buffer.from(txt, 'ascii'), Buffer.from([0])]);

// Ponto P-256 sem compressao (65 bytes, 0x04||x||y) -> chave publica do Node.
function chavePublicaDoPonto(ponto) {
  const b = Buffer.from(ponto);
  if (b.length !== 65 || b[0] !== 4) throw new Error('chave p256dh invalida');
  return crypto.createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: b64u(b.subarray(1, 33)), y: b64u(b.subarray(33, 65)) },
    format: 'jwk'
  });
}

function pontoDaChave(chavePublica) {
  const jwk = chavePublica.export({ format: 'jwk' });
  return Buffer.concat([Buffer.from([4]), deB64u(jwk.x), deB64u(jwk.y)]);
}

// Corpo cifrado no formato aes128gcm (RFC 8188/8291). `fixo` so existe para os
// testes poderem reproduzir os vetores da RFC.
function cifrar(texto, p256dh, auth, fixo) {
  const uaPublica = chavePublicaDoPonto(deB64u(p256dh));
  const uaPonto = deB64u(p256dh);
  const par = fixo && fixo.par ? fixo.par : crypto.generateKeyPairSync('ec', { namedCurve: CURVA });
  const asPonto = pontoDaChave(par.publicKey);
  const salt = fixo && fixo.salt ? fixo.salt : crypto.randomBytes(16);

  const segredo = crypto.diffieHellman({ privateKey: par.privateKey, publicKey: uaPublica });
  // O "auth secret" do aparelho entra primeiro, amarrando a chave aquele aparelho.
  const prk = hmac(deB64u(auth), segredo);
  const ikm = hmac(prk, Buffer.concat([rotulo('WebPush: info'), uaPonto, asPonto, Buffer.from([1])]));

  const cek = hkdf(salt, ikm, rotulo('Content-Encoding: aes128gcm'), 16);
  const nonce = hkdf(salt, ikm, rotulo('Content-Encoding: nonce'), 12);

  // 0x02 e o delimitador de fim de registro (ultimo registro, sem enchimento).
  const claro = Buffer.concat([Buffer.from(texto, 'utf8'), Buffer.from([2])]);
  const cifra = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const corpo = Buffer.concat([cifra.update(claro), cifra.final(), cifra.getAuthTag()]);

  const cabecalho = Buffer.alloc(5);
  cabecalho.writeUInt32BE(4096, 0);   // tamanho do registro
  cabecalho.writeUInt8(asPonto.length, 4);
  return Buffer.concat([salt, cabecalho, asPonto, corpo]);
}

// --- chaves e assinaturas --------------------------------------------------
function gerarVapid() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: CURVA });
  return {
    publicKey: b64u(pontoDaChave(publicKey)),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' })
  };
}

function jwtVapid(origem, vapid, contato) {
  const cabecalho = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const corpo = b64u(JSON.stringify({
    aud: origem, exp: Math.floor(Date.now() / 1000) + TTL_JWT, sub: contato || 'mailto:nvr@localhost'
  }));
  const dados = Buffer.from(`${cabecalho}.${corpo}`);
  // O JWT quer r||s cru (64 bytes); sem dsaEncoding o Node devolveria DER.
  const assinatura = crypto.sign('sha256', dados,
    { key: crypto.createPrivateKey(vapid.privateKey), dsaEncoding: 'ieee-p1363' });
  return `${cabecalho}.${corpo}.${b64u(assinatura)}`;
}

// --- gerenciador -----------------------------------------------------------
class Push {
  constructor(getConfig, salvarConfig, log) {
    this.getConfig = getConfig;
    this.salvarConfig = salvarConfig;
    this.log = log || (() => {});
    this.assinaturas = [];
    this._carregar();
  }

  _arquivo() { return path.join(this.getConfig().outBase, 'events', 'push.json'); }

  _carregar() {
    try { this.assinaturas = JSON.parse(fs.readFileSync(this._arquivo(), 'utf8')) || []; }
    catch (_) { this.assinaturas = []; }
  }

  _salvar() {
    try {
      fs.mkdirSync(path.dirname(this._arquivo()), { recursive: true });
      fs.writeFileSync(this._arquivo(), JSON.stringify(this.assinaturas, null, 2));
    } catch (e) { this.log('push', `nao consegui salvar as assinaturas: ${e.message}`); }
  }

  // A chave publica VAPID e a mesma para sempre: trocar invalidaria todas as
  // assinaturas ja feitas (cada aparelho teria de se inscrever de novo).
  chavePublica() {
    const cfg = this.getConfig();
    if (cfg.vapid && cfg.vapid.publicKey && cfg.vapid.privateKey) return cfg.vapid.publicKey;
    const novo = gerarVapid();
    this.log('push', 'chaves VAPID criadas');
    this.salvarConfig({ vapid: novo });
    return novo.publicKey;
  }

  inscrever(assinatura, apelido) {
    if (!assinatura || !assinatura.endpoint || !assinatura.keys ||
        !assinatura.keys.p256dh || !assinatura.keys.auth) throw new Error('assinatura incompleta');
    const i = this.assinaturas.findIndex(a => a.endpoint === assinatura.endpoint);
    const reg = {
      endpoint: assinatura.endpoint,
      keys: { p256dh: assinatura.keys.p256dh, auth: assinatura.keys.auth },
      apelido: apelido || (i >= 0 ? this.assinaturas[i].apelido : '') || 'aparelho',
      criadoEm: i >= 0 ? this.assinaturas[i].criadoEm : Date.now()
    };
    if (i >= 0) this.assinaturas[i] = reg; else this.assinaturas.push(reg);
    this._salvar();
    this.log('push', `aparelho inscrito (${this.assinaturas.length} no total)`);
    return { total: this.assinaturas.length };
  }

  desinscrever(endpoint) {
    const antes = this.assinaturas.length;
    this.assinaturas = this.assinaturas.filter(a => a.endpoint !== endpoint);
    if (this.assinaturas.length !== antes) this._salvar();
    return { total: this.assinaturas.length };
  }

  lista() {
    return this.assinaturas.map(a => ({
      apelido: a.apelido, criadoEm: a.criadoEm,
      servico: (() => { try { return new URL(a.endpoint).host; } catch (_) { return '?'; } })(),
      id: crypto.createHash('sha256').update(a.endpoint).digest('hex').slice(0, 12)
    }));
  }

  // Silencio programado. Alerta de pessoa continua valendo de madrugada (e
  // justamente quando importa); o que cala sao chegada/saida de morador.
  _mudo(tipo) {
    const cfg = this.getConfig();
    const q = cfg.notify && cfg.notify.quiet;
    if (!q || !q.from || !q.to) return false;
    // o que e seguranca continua valendo de madrugada
    if (['person', 'tamper', 'offline', 'online', 'portao'].includes(tipo)) return false;
    const agora = new Date();
    const min = agora.getHours() * 60 + agora.getMinutes();
    const [hf, mf] = String(q.from).split(':').map(Number);
    const [ht, mt] = String(q.to).split(':').map(Number);
    const de = hf * 60 + (mf || 0), ate = ht * 60 + (mt || 0);
    return de <= ate ? (min >= de && min < ate) : (min >= de || min < ate);
  }

  quer(tipo) {
    const n = (this.getConfig().notify || {});
    if (tipo === 'online') tipo = 'offline';   // "voltou" segue a mesma chave de "caiu"
    if (n[tipo] === false) return false;
    if (n[tipo] === true) return !this._mudo(tipo);
    return tipo === 'person' || tipo === 'tamper' ? !this._mudo(tipo) : false;
  }

  // Manda para todos os aparelhos. 404/410 = aparelho que desinstalou o app:
  // sai da lista sozinho, senao a fila cresceria para sempre.
  async enviar(aviso) {
    const cfg = this.getConfig();
    if (!this.assinaturas.length) return { enviados: 0, removidos: 0 };
    const vapid = cfg.vapid;
    if (!vapid || !vapid.privateKey) { this.chavePublica(); return { enviados: 0, removidos: 0 }; }
    const texto = JSON.stringify(aviso);
    let enviados = 0;
    const remover = [];
    await Promise.all(this.assinaturas.map(async (a) => {
      try {
        const alvo = new URL(a.endpoint);
        const corpo = cifrar(texto, a.keys.p256dh, a.keys.auth);
        const jwt = jwtVapid(alvo.origin, this.getConfig().vapid, cfg.notify && cfg.notify.contato);
        const status = await this._post(alvo, corpo, jwt, this.getConfig().vapid.publicKey);
        if (status === 404 || status === 410) remover.push(a.endpoint);
        else if (status >= 200 && status < 300) enviados++;
        else this.log('push', `servico respondeu ${status} (${alvo.host})`);
      } catch (e) { this.log('push', `falha ao avisar: ${e.message}`); }
    }));
    if (remover.length) {
      this.assinaturas = this.assinaturas.filter(a => !remover.includes(a.endpoint));
      this._salvar();
      this.log('push', `${remover.length} aparelho(s) sem assinatura valida foram removidos`);
    }
    return { enviados, removidos: remover.length };
  }

  _post(alvo, corpo, jwt, chavePublica) {
    return new Promise((resolve, reject) => {
      const req = https.request({
        host: alvo.host, path: alvo.pathname + alvo.search, method: 'POST', timeout: 10000,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          'Content-Length': corpo.length,
          'TTL': String(TTL_AVISO),
          'Urgency': 'high',
          'Authorization': `vapid t=${jwt}, k=${chavePublica}`
        }
      }, (r) => { r.resume(); r.on('end', () => resolve(r.statusCode)); });
      req.on('timeout', () => req.destroy(new Error('servico de push nao respondeu')));
      req.on('error', reject);
      req.end(corpo);
    });
  }
}

module.exports = Push;
module.exports.cifrar = cifrar;
module.exports.gerarVapid = gerarVapid;
module.exports.jwtVapid = jwtVapid;
