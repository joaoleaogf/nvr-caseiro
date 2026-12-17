// Sessao do hub: um token aleatorio no cookie, o hash dele no banco. Da para
// derrubar uma sessao (sair, ou "sair de todos os aparelhos") so apagando a
// linha -- coisa que um cookie assinado sozinho nao permite.
import crypto from 'node:crypto';
import { db } from './db.js';

export const COOKIE = 'hub_sessao';
const VALIDADE_DIAS = 30;
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');

export function lerCookies(request) {
  const out = {};
  for (const p of (request.headers.get('cookie') || '').split(';')) {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  }
  return out;
}

export function cookie(nome, valor, { maxAge, seguro, caminho = '/' } = {}) {
  return [`${nome}=${encodeURIComponent(valor)}`, `Path=${caminho}`, 'HttpOnly', 'SameSite=Lax',
    maxAge != null ? `Max-Age=${maxAge}` : null, seguro ? 'Secure' : null].filter(Boolean).join('; ');
}

// Faxina a cada login: o que a politica de privacidade promete apagar, apaga.
// Sessao vencida, convite vencido sem aceite, convite aceito ha mais de 30 dias.
// No login e nao num cron porque e raro, barato e nao precisa de mais nada.
async function faxina() {
  await db()`delete from sessoes where expira_em < now()`;
  await db()`delete from convites where (aceito_em is null and expira_em < now())
    or aceito_em < now() - interval '30 days'`;
}

export async function criarSessao(usuarioId, aparelho) {
  await faxina().catch((e) => console.error('faxina falhou:', e.message));
  const token = crypto.randomBytes(32).toString('base64url');
  await db()`insert into sessoes (hash, usuario_id, expira_em, aparelho)
    values (${hash(token)}, ${usuarioId}, now() + ${`${VALIDADE_DIAS} days`}::interval, ${String(aparelho || '').slice(0, 120)})`;
  return { token, maxAge: VALIDADE_DIAS * 86400 };
}

export async function usuarioDaSessao(request) {
  const token = lerCookies(request)[COOKIE];
  if (!token) return null;
  const r = await db()`select u.id, u.email, u.nome, u.foto from sessoes s
    join usuarios u on u.id = s.usuario_id
    where s.hash = ${hash(token)} and s.expira_em > now()`;
  return r[0] || null;
}

export async function apagarSessao(request) {
  const token = lerCookies(request)[COOKIE];
  if (token) await db()`delete from sessoes where hash = ${hash(token)}`;
}
