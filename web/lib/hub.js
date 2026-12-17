'use strict';
// O gravador confiando no hub (login com Google) sem precisar de senha propria.
//
// Duas coisas, e a ordem importa:
//   1) VINCULAR, uma vez, pelo dono: o gravador passa a pertencer a UMA casa do
//      hub. Sem isto, qualquer pessoa poderia criar uma casa no hub, apontar o
//      endereco para este gravador e entrar com um token valido -- valido, mas
//      de outra casa.
//   2) ENTRAR, sempre: um token de 10 min do hub vira uma sessao aqui. O
//      gravador confere a assinatura com a chave publica do hub, a casa e a
//      validade; nao fala com o Google nem com o banco de ninguem.
//
// Os tokens sao ES256 (JWT). A conferencia e a mesma do hub (painel/api/_lib/jwt.js),
// repetida aqui porque os dois vivem em lugares diferentes e nao compartilham codigo.
const crypto = require('crypto');

const AUD_ENTRAR = 'nvr-agente';
const AUD_VINCULAR = 'nvr-vinculo';
const JWKS_RETRY_MS = 5 * 60 * 1000;   // chave desconhecida: no maximo uma busca a cada 5 min

const deB64u = (s) => Buffer.from(String(s || ''), 'base64url');

function partes(token) {
  const p = String(token || '').split('.');
  if (p.length !== 3) throw new Error('token malformado');
  return { cab: JSON.parse(deB64u(p[0])), carga: JSON.parse(deB64u(p[1])), assinado: `${p[0]}.${p[1]}`, assinatura: deB64u(p[2]) };
}

class Hub {
  constructor(getConfig, salvar, log) {
    this.getConfig = getConfig;
    this.salvar = salvar;
    this.log = log || (() => {});
    this.buscouEm = 0;
    this.usados = new Map();   // jti -> expira (ms): cada token de entrada vale uma vez
  }

  url() { return String(this.getConfig().hubUrl || 'https://cameras.exemplo.com.br').replace(/\/$/, ''); }
  vinculo() { return this.getConfig().hub || null; }

  // Chaves publicas do hub. Guardadas na config no vinculo; se o hub trocar de
  // chave, um kid desconhecido dispara uma nova busca (com freio).
  async _chave(kid) {
    let h = this.vinculo();
    let k = h && (h.jwks || []).find(x => x.kid === kid);
    if (k) return k;
    if (Date.now() - this.buscouEm < JWKS_RETRY_MS) throw new Error('chave do hub desconhecida');
    this.buscouEm = Date.now();
    const chaves = await this._buscarJwks();
    if (h) { h = Object.assign({}, h, { jwks: chaves }); this.salvar({ hub: h }); }
    k = chaves.find(x => x.kid === kid);
    if (!k) throw new Error('chave do hub desconhecida');
    return k;
  }

  async _buscarJwks() {
    const r = await fetch(`${this.url()}/api/jwks`);
    if (!r.ok) throw new Error(`hub respondeu ${r.status} ao pedir as chaves`);
    const { keys } = await r.json();
    return (keys || []).filter(k => k.kty === 'EC' && k.crv === 'P-256');
  }

  async _conferir(token, { aud, chaves }) {
    const { cab, carga, assinado, assinatura } = partes(token);
    if (cab.alg !== 'ES256') throw new Error('algoritmo inesperado');
    const jwk = chaves ? chaves.find(k => k.kid === cab.kid) : await this._chave(cab.kid);
    if (!jwk) throw new Error('chave do hub desconhecida');
    const pub = crypto.createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, format: 'jwk' });
    if (!crypto.verify('sha256', Buffer.from(assinado), { key: pub, dsaEncoding: 'ieee-p1363' }, assinatura)) {
      throw new Error('assinatura do hub nao confere');
    }
    const agora = Math.floor(Date.now() / 1000);
    // o emissor tem de ser O hub configurado -- e nao "qualquer hub"
    if (carga.iss !== this.url()) throw new Error('token de outro hub');
    if (carga.aud !== aud) throw new Error('token para outro uso');
    if (!(carga.exp > agora) || carga.nbf > agora + 5) throw new Error('token vencido');
    return carga;
  }

  // Liga este gravador a uma casa. Quem chama ja esta autenticado como dono
  // AQUI (senha do gravador, ou rede de casa) -- o token so diz qual casa.
  async vincular(token, hostDoPedido) {
    const chaves = await this._buscarJwks();
    const c = await this._conferir(token, { aud: AUD_VINCULAR, chaves });
    if (c.papel !== 'dono') throw new Error('so o dono da casa vincula o gravador');
    // o token nomeia o gravador para o qual foi emitido: um token de vinculo
    // pego no caminho nao serve para vincular OUTRO gravador
    let alvo = '';
    try { alvo = new URL(c.agente).host; } catch (_) {}
    if (!alvo || alvo.toLowerCase() !== String(hostDoPedido || '').toLowerCase()) {
      throw new Error(`este token e para ${alvo || '?'}, nao para ${hostDoPedido}`);
    }
    const h = { casa: c.casa, casaNome: c.casaNome || null, por: c.email, em: Date.now(), jwks: chaves };
    this.salvar({ hub: h });
    this.log('hub', `gravador vinculado a casa "${h.casaNome}" por ${c.email}`);
    return h;
  }

  desvincular() { this.salvar({ hub: null }); this.log('hub', 'vinculo com o hub removido'); }

  // Token do hub -> quem e e o que pode. So vale para a casa vinculada, e uma vez.
  async entrar(token) {
    const h = this.vinculo();
    if (!h) throw new Error('este gravador ainda nao foi vinculado a uma casa');
    const c = await this._conferir(token, { aud: AUD_ENTRAR });
    if (c.casa !== h.casa) throw new Error('token de outra casa');
    if (!['dono', 'morador', 'convidado'].includes(c.papel)) throw new Error('papel desconhecido');
    const agora = Date.now();
    for (const [j, ate] of this.usados) if (ate < agora) this.usados.delete(j);
    if (!c.jti || this.usados.has(c.jti)) throw new Error('token ja usado');
    this.usados.set(c.jti, c.exp * 1000);
    return { papel: c.papel, email: c.email, nome: c.nome || null, sub: c.sub };
  }

  publico() {
    const h = this.vinculo();
    return h ? { url: this.url(), casa: h.casa, casaNome: h.casaNome } : null;
  }
}

module.exports = Hub;
