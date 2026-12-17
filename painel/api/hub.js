// Hub: login com Google, casas, membros, convites e o token que cada agente aceita.
//
// Uma funcao so, com o roteamento aqui dentro (o vercel.json manda /api/* para ca
// com o caminho em ?rota=). O mesmo desenho do servidor de casa, e uma instancia
// quente atende tudo -- inclusive o cache das chaves do Google.
//
// O hub nunca ve video, foto ou evento: ele so responde "quem e voce" e "o que
// voce pode ver". O navegador fala direto com o agente da casa.
import crypto from 'node:crypto';
import { db } from './_lib/db.js';
import { COOKIE, cookie, lerCookies, criarSessao, usuarioDaSessao, apagarSessao } from './_lib/sessao.js';
import { b64u, verificarIdTokenGoogle, assinarTokenCasa, jwks } from './_lib/jwt.js';

// So estes enderecos podem receber o login: sao os cadastrados no Google, e
// conferir aqui impede que um Host forjado desvie o redirecionamento.
const ORIGENS = new Set(['https://cameras.exemplo.com.br', 'http://localhost:3000',
  ...String(process.env.HUB_ORIGENS || '').split(',').map(s => s.trim()).filter(Boolean)]);
const PAPEIS = new Set(['dono', 'morador', 'convidado']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONVITE_DIAS = 7;
const AUD_AGENTE = 'nvr-agente';
// Os gravadores moram sob este dominio (o hub cria o tunel de cada casa aqui).
// Tem de bater com o CSP do vercel.json: um endereco fora dele o navegador
// barra, e o dono salvaria uma casa que o painel nunca consegue abrir.
const DOMINIO_AGENTES = String(process.env.HUB_DOMINIO_AGENTES || 'exemplo.com.br').toLowerCase();

// --- respostas -----------------------------------------------------------------
class Erro extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const json = (status, obj, cookies = []) => {
  const h = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  for (const c of cookies) h.append('set-cookie', c);
  return new Response(JSON.stringify(obj), { status, headers: h });
};
const redirecionar = (destino, cookies = []) => {
  const h = new Headers({ location: destino, 'cache-control': 'no-store' });
  for (const c of cookies) h.append('set-cookie', c);
  return new Response(null, { status: 302, headers: h });
};

function origemDe(request) {
  const u = new URL(request.url);
  return `${u.protocol}//${u.host}`;
}
// Destino depois do login: so caminho local. "//x.com" e "https://x" levariam o
// usuario (logado) para fora do site -- redirecionamento aberto.
const voltaSegura = (v) => (typeof v === 'string' && /^\/(?!\/)[^\s\\]*$/.test(v) ? v : '/casas');

async function corpo(request) {
  if (!/application\/json/.test(request.headers.get('content-type') || '')) throw new Error('corpo deve ser JSON');
  try { return await request.json(); } catch (_) { throw new Error('JSON invalido'); }
}

// --- login com Google --------------------------------------------------------------
async function login(request, url) {
  const origem = origemDe(request);
  if (!ORIGENS.has(origem)) throw new Erro(400, `login nao habilitado para ${origem}`);
  const estado = b64u(crypto.randomBytes(16));
  const verificador = b64u(crypto.randomBytes(32));      // PKCE
  const nonce = b64u(crypto.randomBytes(16));
  const volta = voltaSegura(url.searchParams.get('volta'));
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: `${origem}/api/auth/google/callback`,
    response_type: 'code',
    scope: 'openid email profile',
    state: estado,
    nonce,
    code_challenge: b64u(crypto.createHash('sha256').update(verificador).digest()),
    code_challenge_method: 'S256',
    prompt: 'select_account'
  });
  // O estado da ida fica num cookie de 10 min, so para /api/auth: e ele que
  // prova, na volta, que foi este navegador que comecou o login.
  const temp = b64u(JSON.stringify({ estado, verificador, nonce, volta }));
  return redirecionar(`https://accounts.google.com/o/oauth2/v2/auth?${params}`,
    [cookie('hub_oauth', temp, { maxAge: 600, seguro: origem.startsWith('https'), caminho: '/api/auth' })]);
}

async function callback(request, url) {
  const origem = origemDe(request);
  const seguro = origem.startsWith('https');
  const limpa = cookie('hub_oauth', '', { maxAge: 0, seguro, caminho: '/api/auth' });
  const falha = (motivo) => redirecionar(`/entrar?erro=${encodeURIComponent(motivo)}`, [limpa]);

  if (url.searchParams.get('error')) return falha('o login foi cancelado');
  let ida;
  try { ida = JSON.parse(Buffer.from(lerCookies(request).hub_oauth || '', 'base64url')); } catch (_) { ida = null; }
  if (!ida || !ida.estado || url.searchParams.get('state') !== ida.estado) {
    return falha('o login expirou ou foi aberto em outra aba; tente de novo');
  }

  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: url.searchParams.get('code') || '',
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${origem}/api/auth/google/callback`,
      grant_type: 'authorization_code',
      code_verifier: ida.verificador
    })
  });
  const tok = await r.json().catch(() => ({}));
  if (!r.ok || !tok.id_token) {
    console.error('troca de codigo falhou', r.status, tok.error, tok.error_description);
    return falha('o Google recusou o login');
  }

  let g;
  try { g = await verificarIdTokenGoogle(tok.id_token, { clientId: process.env.GOOGLE_CLIENT_ID, nonce: ida.nonce }); }
  catch (e) { console.error('id_token recusado:', e.message); return falha('nao consegui confirmar o login'); }

  const [u] = await db()`insert into usuarios (google_sub, email, nome, foto)
    values (${g.sub}, ${g.email.toLowerCase()}, ${g.name || null}, ${g.picture || null})
    on conflict (google_sub) do update set email = excluded.email, nome = excluded.nome,
      foto = excluded.foto, visto_em = now()
    returning id`;
  const s = await criarSessao(u.id, request.headers.get('user-agent'));
  return redirecionar(voltaSegura(ida.volta),
    [limpa, cookie(COOKIE, s.token, { maxAge: s.maxAge, seguro })]);
}

// --- permissao ---------------------------------------------------------------------
async function papelNa(casaId, usuarioId) {
  if (!UUID.test(casaId)) throw new Erro(404, 'casa inexistente');
  const r = await db()`select papel from membros where casa_id = ${casaId} and usuario_id = ${usuarioId}`;
  // "nao existe" e "nao e sua" dao a mesma resposta: nao se descobre casa alheia
  if (!r[0]) throw new Erro(404, 'casa inexistente');
  return r[0].papel;
}
async function exigeDono(casaId, usuarioId) {
  if (await papelNa(casaId, usuarioId) !== 'dono') throw new Erro(403, 'so o dono da casa pode fazer isso');
}
// Toda casa precisa de pelo menos um dono: senao ela vira orfa, ninguem mais
// consegue convidar, trocar o endereco ou excluir.
async function sobraDono(casaId, saindoId) {
  const r = await db()`select count(*)::int as n from membros
    where casa_id = ${casaId} and papel = 'dono' and usuario_id <> ${saindoId}`;
  return r[0].n > 0;
}

function agenteValido(v) {
  if (v == null || v === '') return null;
  let u;
  try { u = new URL(String(v)); } catch (_) { throw new Erro(400, 'endereco do agente invalido'); }
  // o painel e HTTPS: um agente em HTTP seria bloqueado pelo navegador (conteudo misto)
  if (u.protocol !== 'https:') throw new Erro(400, 'o endereco do agente precisa ser https://');
  const h = u.hostname.toLowerCase();
  if (h !== DOMINIO_AGENTES && !h.endsWith('.' + DOMINIO_AGENTES)) {
    throw new Erro(400, `o gravador precisa estar em um endereco *.${DOMINIO_AGENTES}`);
  }
  return u.origin;
}

// --- casas ------------------------------------------------------------------------
async function eu(usuario) {
  const casas = await db()`select c.id, c.nome, c.agente_url, m.papel,
      (select count(*)::int from membros x where x.casa_id = c.id) as membros
    from membros m join casas c on c.id = m.casa_id
    where m.usuario_id = ${usuario.id} order by c.criada_em`;
  return { usuario, casas: casas.map(c => ({ id: c.id, nome: c.nome, papel: c.papel,
    agenteUrl: c.agente_url, membros: c.membros })) };
}

async function criarCasa(usuario, b) {
  const nome = String(b.nome || '').trim().slice(0, 60);
  if (!nome) throw new Erro(400, 'dê um nome para a casa');
  const agente = agenteValido(b.agenteUrl);
  // casa e dono nascem juntos: uma casa sem dono nunca chega a existir
  const [c] = await db()`with nova as (
      insert into casas (nome, agente_url, criada_por) values (${nome}, ${agente}, ${usuario.id}) returning id)
    insert into membros (casa_id, usuario_id, papel) select id, ${usuario.id}, 'dono' from nova
    returning casa_id as id`;
  return { id: c.id };
}

async function verCasa(usuario, id) {
  const papel = await papelNa(id, usuario.id);
  const [casa] = await db()`select id, nome, agente_url, criada_em from casas where id = ${id}`;
  const membros = await db()`select u.id, u.email, u.nome, u.foto, m.papel, m.desde
    from membros m join usuarios u on u.id = m.usuario_id
    where m.casa_id = ${id} order by (m.papel = 'dono') desc, m.desde`;
  // convites pendentes so interessam (e so aparecem) para o dono
  const convites = papel === 'dono' ? await db()`select codigo, email, papel, expira_em, usos from convites
    where casa_id = ${id} and aceito_em is null and expira_em > now() order by criado_em desc` : [];
  return { id: casa.id, nome: casa.nome, agenteUrl: casa.agente_url, meuPapel: papel,
    membros: membros.map(m => ({ id: m.id, email: m.email, nome: m.nome, foto: m.foto, papel: m.papel, voce: m.id === usuario.id })),
    convites: convites.map(c => ({ codigo: c.codigo, email: c.email, papel: c.papel, expiraEm: c.expira_em, usos: c.usos })) };
}

async function editarCasa(usuario, id, b) {
  await exigeDono(id, usuario.id);
  if (b.nome != null) {
    const nome = String(b.nome).trim().slice(0, 60);
    if (!nome) throw new Erro(400, 'dê um nome para a casa');
    await db()`update casas set nome = ${nome} where id = ${id}`;
  }
  if (b.agenteUrl !== undefined) await db()`update casas set agente_url = ${agenteValido(b.agenteUrl)} where id = ${id}`;
  return { ok: true };
}

async function excluirCasa(usuario, id) {
  await exigeDono(id, usuario.id);
  await db()`delete from casas where id = ${id}`;   // membros e convites vao junto (cascade)
  return { ok: true };
}

// --- membros e convites ---------------------------------------------------------
async function convidar(usuario, id, b, origem) {
  await exigeDono(id, usuario.id);
  // Sem e-mail = link de grupo: quem tiver o link entra, quantas pessoas forem,
  // ate vencer ou o dono cancelar. Pratico para mandar no grupo da casa; o preco
  // e que um link vazado serve para quem o abrir -- o dono ve quem entrou, tira
  // com um clique e cancela o link.
  const email = String(b.email || '').trim().toLowerCase() || null;
  const papel = String(b.papel || 'morador');
  if (email && !EMAIL.test(email)) throw new Erro(400, 'e-mail invalido');
  if (!PAPEIS.has(papel)) throw new Erro(400, 'papel invalido');
  // um link encaminhado para o grupo errado daria a POSSE da casa a estranhos
  if (!email && papel === 'dono') throw new Erro(400, 'link de grupo nao pode dar papel de dono; convide o dono pelo e-mail');
  if (email) {
    const ja = await db()`select 1 from membros m join usuarios u on u.id = m.usuario_id
      where m.casa_id = ${id} and u.email = ${email}`;
    if (ja[0]) throw new Erro(409, 'essa pessoa ja e da casa');
  }
  const codigo = b64u(crypto.randomBytes(16));
  const [c] = await db()`insert into convites (codigo, casa_id, email, papel, criado_por, expira_em)
    values (${codigo}, ${id}, ${email}, ${papel}, ${usuario.id}, now() + ${`${CONVITE_DIAS} days`}::interval)
    returning expira_em`;
  return { codigo, link: `${origem}/convite?c=${codigo}`, expiraEm: c.expira_em };
}

async function cancelarConvite(usuario, id, codigo) {
  await exigeDono(id, usuario.id);
  await db()`delete from convites where codigo = ${codigo} and casa_id = ${id} and aceito_em is null`;
  return { ok: true };
}

async function mudarPapel(usuario, id, alvo, b) {
  await exigeDono(id, usuario.id);
  const papel = String(b.papel || '');
  if (!PAPEIS.has(papel)) throw new Erro(400, 'papel invalido');
  if (!UUID.test(alvo)) throw new Erro(404, 'membro inexistente');
  if (papel !== 'dono' && !await sobraDono(id, alvo)) throw new Erro(409, 'a casa precisa de pelo menos um dono');
  const r = await db()`update membros set papel = ${papel} where casa_id = ${id} and usuario_id = ${alvo} returning 1`;
  if (!r[0]) throw new Erro(404, 'membro inexistente');
  return { ok: true };
}

// Tirar alguem (dono) ou sair (qualquer um, de si mesmo).
async function removerMembro(usuario, id, alvo) {
  if (!UUID.test(alvo)) throw new Erro(404, 'membro inexistente');
  const meu = await papelNa(id, usuario.id);
  if (alvo !== usuario.id && meu !== 'dono') throw new Erro(403, 'so o dono da casa pode tirar alguem');
  if (!await sobraDono(id, alvo)) {
    const [p] = await db()`select papel from membros where casa_id = ${id} and usuario_id = ${alvo}`;
    if (p && p.papel === 'dono') throw new Erro(409, 'a casa ficaria sem dono: passe a posse para alguem ou exclua a casa');
  }
  await db()`delete from membros where casa_id = ${id} and usuario_id = ${alvo}`;
  return { ok: true };
}

async function verConvite(codigo, usuario) {
  const [c] = await db()`select c.email, c.papel, c.expira_em, c.aceito_em, k.nome as casa, u.nome as por
    from convites c join casas k on k.id = c.casa_id left join usuarios u on u.id = c.criado_por
    where c.codigo = ${codigo}`;
  if (!c) throw new Erro(404, 'convite inexistente');
  return { casa: c.casa, papel: c.papel, email: c.email, por: c.por,
    valido: !c.aceito_em && new Date(c.expira_em) > new Date(),
    aceito: !!c.aceito_em, logado: usuario ? { email: usuario.email } : null };
}

async function aceitarConvite(usuario, codigo) {
  const [c] = await db()`select casa_id, email, papel from convites
    where codigo = ${codigo} and aceito_em is null and expira_em > now()`;
  if (!c) throw new Erro(410, 'esse convite ja foi usado, venceu ou foi cancelado');
  // Convite com e-mail e daquela conta: um link encaminhado nao abre a casa para
  // outra. Convite sem e-mail vale para quem aceitar primeiro.
  if (c.email && c.email !== usuario.email.toLowerCase()) {
    throw new Erro(403, `esse convite e para ${c.email}; voce entrou como ${usuario.email}`);
  }
  // quem ja e da casa so e levado para ela: nao muda papel nem conta uso
  const ja = await db()`select 1 from membros where casa_id = ${c.casa_id} and usuario_id = ${usuario.id}`;
  if (ja[0]) return { casa: c.casa_id, jaEra: true };

  if (!c.email) {
    // link de grupo: fica aberto, so conta quem entrou
    await db()`insert into membros (casa_id, usuario_id, papel) values (${c.casa_id}, ${usuario.id}, ${c.papel})
      on conflict (casa_id, usuario_id) do nothing`;
    await db()`update convites set usos = usos + 1 where codigo = ${codigo}`;
    return { casa: c.casa_id };
  }
  // convite pessoal: uso unico. "aceito_em is null" no proprio update garante
  // que dois cliques simultaneos nao valem duas vezes.
  const [ganhou] = await db()`update convites set aceito_por = ${usuario.id}, aceito_em = now()
    where codigo = ${codigo} and aceito_em is null returning 1`;
  if (!ganhou) throw new Erro(410, 'esse convite acabou de ser usado');
  await db()`insert into membros (casa_id, usuario_id, papel) values (${c.casa_id}, ${usuario.id}, ${c.papel})
    on conflict (casa_id, usuario_id) do nothing`;
  return { casa: c.casa_id };
}

// Token curto para falar com o agente da casa. O papel vai dentro: e o agente que
// decide o que um "convidado" pode ver, sem perguntar nada ao hub.
async function tokenCasa(usuario, id, origem) {
  const papel = await papelNa(id, usuario.id);
  const [casa] = await db()`select agente_url from casas where id = ${id}`;
  const validade = 600;
  return { token: assinarTokenCasa({ iss: origem, aud: AUD_AGENTE, sub: usuario.id, email: usuario.email,
    nome: usuario.nome, casa: id, papel }, validade), validadeSeg: validade, agenteUrl: casa.agente_url, papel };
}

// Leva o navegador ate o gravador da casa com um token, para ele entrar (ou ser
// vinculado) sem senha. O token vai no FRAGMENTO (#...): o navegador nao o
// envia ao servidor, entao ele nao aparece em log de proxy nem no Cloudflare --
// quem le e o JavaScript da pagina do gravador, que troca por uma sessao.
//   vincular: so o dono, uma vez -- o gravador passa a pertencer a esta casa
//   entrar:   qualquer membro, sempre -- vira uma sessao com o papel dele
async function irAoGravador(usuario, id, tipo, origem) {
  const papel = await papelNa(id, usuario.id);
  if (tipo === 'vincular' && papel !== 'dono') throw new Erro(403, 'so o dono da casa vincula o gravador');
  const [casa] = await db()`select nome, agente_url from casas where id = ${id}`;
  if (!casa.agente_url) throw new Erro(409, 'esta casa ainda nao tem gravador');
  const token = assinarTokenCasa({ iss: origem, aud: tipo === 'vincular' ? 'nvr-vinculo' : AUD_AGENTE,
    sub: usuario.id, email: usuario.email, nome: usuario.nome, casa: id, casaNome: casa.nome, papel,
    agente: casa.agente_url }, tipo === 'vincular' ? 600 : 120);
  return redirecionar(`${casa.agente_url}/#${tipo === 'vincular' ? 'vincular' : 'hub'}=${token}`);
}

// --- roteador ---------------------------------------------------------------------
async function rotear(request) {
  const url = new URL(request.url);
  const rota = String(url.searchParams.get('rota') || '').split('/').filter(Boolean);
  const m = request.method;
  const origem = origemDe(request);

  // Escrita so do proprio site: o cookie SameSite=Lax ja barra o grosso, e isto
  // fecha o resto (formulario de outro site nao manda Origin igual ao nosso).
  if (m !== 'GET' && m !== 'HEAD') {
    const o = request.headers.get('origin');
    if (o && !ORIGENS.has(o)) throw new Erro(403, 'origem nao autorizada');
  }

  if (rota[0] === 'jwks' && m === 'GET') {
    return new Response(JSON.stringify(jwks()), { headers: { 'content-type': 'application/json',
      'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' } });
  }
  if (rota.join('/') === 'auth/google/login' && m === 'GET') return login(request, url);
  if (rota.join('/') === 'auth/google/callback' && m === 'GET') return callback(request, url);
  if (rota.join('/') === 'auth/sair' && m === 'POST') {
    await apagarSessao(request);
    return json(200, { ok: true }, [cookie(COOKIE, '', { maxAge: 0, seguro: origem.startsWith('https') })]);
  }

  const usuario = await usuarioDaSessao(request);
  // Os saltos ao gravador sao navegacao, nao chamada de API: sem login, o certo
  // e mandar entrar e voltar para ca, e nao devolver um JSON 401 na tela.
  const salto = rota[0] === 'casas' && rota[1] && (rota[2] === 'entrar' || rota[2] === 'vincular') && m === 'GET';
  if (salto && !usuario) return redirecionar(`/entrar?volta=${encodeURIComponent('/api/' + rota.join('/'))}`);
  // ver um convite nao exige login: a pagina precisa dizer "entre para aceitar"
  if (rota[0] === 'convites' && rota[1] && !rota[2] && m === 'GET') return json(200, await verConvite(rota[1], usuario));
  if (!usuario) throw new Erro(401, 'entre com sua conta Google');

  if (rota[0] === 'eu' && m === 'GET') return json(200, await eu(usuario));
  if (rota[0] === 'convites' && rota[1] && rota[2] === 'aceitar' && m === 'POST') {
    return json(200, await aceitarConvite(usuario, rota[1]));
  }
  if (rota[0] === 'casas') {
    const [, id, sub, alvo] = rota;
    if (!id && m === 'POST') return json(201, await criarCasa(usuario, await corpo(request)));
    if (id && !sub && m === 'GET') return json(200, await verCasa(usuario, id));
    if (id && !sub && m === 'PATCH') return json(200, await editarCasa(usuario, id, await corpo(request)));
    if (id && !sub && m === 'DELETE') return json(200, await excluirCasa(usuario, id));
    if (id && sub === 'token' && m === 'GET') return json(200, await tokenCasa(usuario, id, origem));
    if (id && (sub === 'entrar' || sub === 'vincular') && m === 'GET') return irAoGravador(usuario, id, sub, origem);
    if (id && sub === 'convites' && !alvo && m === 'POST') return json(201, await convidar(usuario, id, await corpo(request), origem));
    if (id && sub === 'convites' && alvo && m === 'DELETE') return json(200, await cancelarConvite(usuario, id, alvo));
    if (id && sub === 'membros' && alvo && m === 'PATCH') return json(200, await mudarPapel(usuario, id, alvo, await corpo(request)));
    if (id && sub === 'membros' && alvo && m === 'DELETE') return json(200, await removerMembro(usuario, id, alvo));
  }
  throw new Erro(404, 'rota inexistente');
}

async function tratar(request) {
  try { return await rotear(request); }
  catch (e) {
    if (e instanceof Erro) return json(e.status, { erro: e.message });
    if (e.message === 'corpo deve ser JSON' || e.message === 'JSON invalido') return json(400, { erro: e.message });
    console.error(e);
    return json(500, { erro: 'erro interno' });
  }
}

export const GET = tratar;
export const POST = tratar;
export const PATCH = tratar;
export const DELETE = tratar;
