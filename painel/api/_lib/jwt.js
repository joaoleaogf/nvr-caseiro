// JWT sem biblioteca: o `crypto` do Node faz as duas coisas que o hub precisa.
//
//   verificarIdTokenGoogle  RS256 -- prova que o login veio mesmo do Google, para
//                           este app, com o nonce que nos mesmos geramos.
//   assinarTokenCasa        ES256 -- "fulano, casa X, papel Y, vale 10 min". E o
//                           que o agente de cada casa aceita; ele confere com a
//                           chave publica em /api/jwks e nao precisa falar com o
//                           Google nem com o banco.
import crypto from 'node:crypto';

export const b64u = (b) => Buffer.from(b).toString('base64url');
const deB64u = (s) => Buffer.from(String(s || ''), 'base64url');
const json64 = (o) => b64u(JSON.stringify(o));

function partes(token) {
  const p = String(token || '').split('.');
  if (p.length !== 3) throw new Error('token malformado');
  return { cab: JSON.parse(deB64u(p[0])), carga: JSON.parse(deB64u(p[1])), assinado: `${p[0]}.${p[1]}`, assinatura: deB64u(p[2]) };
}

// --- Google -----------------------------------------------------------------
const CERTS_GOOGLE = 'https://www.googleapis.com/oauth2/v3/certs';
const EMISSORES_GOOGLE = new Set(['accounts.google.com', 'https://accounts.google.com']);
let certs = { chaves: new Map(), ate: 0 };

// As chaves do Google giram; o cabecalho Cache-Control diz ate quando valem.
async function chaveGoogle(kid) {
  if (Date.now() > certs.ate || !certs.chaves.has(kid)) {
    const r = await fetch(CERTS_GOOGLE);
    if (!r.ok) throw new Error(`chaves do Google indisponiveis (${r.status})`);
    const idade = Number((/max-age=(\d+)/.exec(r.headers.get('cache-control') || '') || [])[1]) || 3600;
    const { keys } = await r.json();
    certs = { chaves: new Map(keys.map(k => [k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })])), ate: Date.now() + idade * 1000 };
  }
  const k = certs.chaves.get(kid);
  if (!k) throw new Error('chave do Google desconhecida');
  return k;
}

// O token vem direto do endpoint do Google por HTTPS com o nosso segredo, entao
// a assinatura ja seria confiavel -- conferir de novo custa ~1 ms e fecha a porta
// para qualquer erro no caminho.
export async function verificarIdTokenGoogle(idToken, { clientId, nonce }) {
  const { cab, carga, assinado, assinatura } = partes(idToken);
  if (cab.alg !== 'RS256') throw new Error('algoritmo inesperado no id_token');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(assinado), await chaveGoogle(cab.kid), assinatura);
  if (!ok) throw new Error('assinatura do id_token nao confere');
  const agora = Math.floor(Date.now() / 1000);
  if (!EMISSORES_GOOGLE.has(carga.iss)) throw new Error('id_token de outro emissor');
  if (carga.aud !== clientId) throw new Error('id_token para outro app');
  if (!(carga.exp > agora - 60)) throw new Error('id_token vencido');
  if (!nonce || carga.nonce !== nonce) throw new Error('nonce nao confere');
  if (!carga.email || carga.email_verified !== true) throw new Error('e-mail do Google nao verificado');
  return carga;
}

// --- tokens das casas ---------------------------------------------------------
let chaveCache = null;
// HUB_CHAVE_PRIVADA = PEM PKCS8 de uma chave P-256, em base64 (variavel de
// ambiente nao gosta de quebra de linha).
function chaveDoHub() {
  if (chaveCache) return chaveCache;
  const b64 = process.env.HUB_CHAVE_PRIVADA;
  if (!b64) throw new Error('HUB_CHAVE_PRIVADA nao configurada');
  const privada = crypto.createPrivateKey(Buffer.from(b64, 'base64').toString('utf8'));
  const jwk = crypto.createPublicKey(privada).export({ format: 'jwk' });
  // kid = impressao digital da chave (RFC 7638): trocar a chave troca o kid
  const impressao = b64u(crypto.createHash('sha256')
    .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })).digest()).slice(0, 16);
  chaveCache = { privada, publica: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, kid: impressao, alg: 'ES256', use: 'sig' } };
  return chaveCache;
}

export function jwks() { return { keys: [chaveDoHub().publica] }; }

export function assinarTokenCasa(carga, validadeSeg = 600) {
  const { privada, publica } = chaveDoHub();
  const agora = Math.floor(Date.now() / 1000);
  const corpo = Object.assign({ iat: agora, nbf: agora - 5, exp: agora + validadeSeg,
    jti: b64u(crypto.randomBytes(12)) }, carga);
  const assinado = `${json64({ alg: 'ES256', typ: 'JWT', kid: publica.kid })}.${json64(corpo)}`;
  // o JWT quer r||s cru (64 bytes); sem dsaEncoding o Node devolveria DER
  const sig = crypto.sign('sha256', Buffer.from(assinado), { key: privada, dsaEncoding: 'ieee-p1363' });
  return `${assinado}.${b64u(sig)}`;
}

// Conferencia do lado de quem recebe (o agente usa a mesma logica).
export function verificarTokenCasa(token, chavePublicaJwk, { aud, iss }) {
  const { cab, carga, assinado, assinatura } = partes(token);
  if (cab.alg !== 'ES256' || cab.kid !== chavePublicaJwk.kid) throw new Error('chave inesperada');
  const pub = crypto.createPublicKey({ key: chavePublicaJwk, format: 'jwk' });
  if (!crypto.verify('sha256', Buffer.from(assinado), { key: pub, dsaEncoding: 'ieee-p1363' }, assinatura)) {
    throw new Error('assinatura nao confere');
  }
  const agora = Math.floor(Date.now() / 1000);
  if (carga.aud !== aud || carga.iss !== iss) throw new Error('token para outro destino');
  if (!(carga.exp > agora) || carga.nbf > agora + 5) throw new Error('token fora da validade');
  return carga;
}
