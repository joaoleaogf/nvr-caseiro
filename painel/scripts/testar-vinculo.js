// Testa a corrente hub -> gravador: vincular, entrar sem senha, papeis e as
// tentativas de burlar. Precisa dos dois de pe:
//   hub      : `vercel dev --listen 3000` nesta pasta
//   gravador : web/server.js com hubUrl=http://localhost:3000, senha configurada
//              e allowedOrigins com http://localhost:3000
//   set -a; . ./.env.local; set +a
//   AGENTE=http://localhost:8097 SENHA_AGENTE=... node scripts/testar-vinculo.js
import { db } from '../api/_lib/db.js';
import { criarSessao } from '../api/_lib/sessao.js';
import http from 'node:http';

const HUB = 'http://localhost:3000';
const AGENTE = process.env.AGENTE || 'http://localhost:8097';
const sql = db();
const suf = Date.now().toString(36);
let ok = 0, falhou = 0;
const confere = (nome, cond, extra = '') => {
  if (cond) ok++; else falhou++;
  console.log(`  ${cond ? '✓' : '✗'} ${nome}${extra ? ' — ' + extra : ''}`);
};

// cliente com "pote de cookies" por servidor, como um navegador
function cliente(sessaoHub) {
  const potes = { [HUB]: sessaoHub ? `hub_sessao=${sessaoHub}` : '', [AGENTE]: '' };
  const f = async (base, metodo, rota, corpo) => {
    const h = { origin: HUB };
    if (potes[base]) h.cookie = potes[base];
    if (corpo !== undefined) h['content-type'] = 'application/json';
    const r = await fetch(base + rota, { method: metodo, headers: h, redirect: 'manual',
      body: corpo !== undefined ? JSON.stringify(corpo) : undefined });
    const sc = r.headers.get('set-cookie');
    if (sc) potes[base] = sc.split(';')[0];
    let j = null; const t = await r.text(); try { j = JSON.parse(t); } catch (_) {}
    return { status: r.status, j, location: r.headers.get('location') };
  };
  f.cookieDe = (base) => potes[base];
  return f;
}
const fragmento = (location, chave) => new URLSearchParams(String(location || '').split('#')[1] || '').get(chave);

async function usuario(nome) {
  const [u] = await sql`insert into usuarios (google_sub, email, nome) values (${'teste-v-' + nome + suf}, ${nome + '-' + suf + '@teste.invalid'}, ${nome}) returning id`;
  return { id: u.id, token: (await criarSessao(u.id, 'teste')).token };
}

try {
  const A = await usuario('dono'), B = await usuario('convidado'), C = await usuario('morador');
  // a casa aponta para o gravador de teste (http://localhost nao passaria na
  // validacao do hub, que exige https em *.exemplo.com.br -- por isso direto no banco)
  const [casa] = await sql`insert into casas (nome, agente_url, criada_por) values ('Casa vinculada', ${AGENTE}, ${A.id}) returning id`;
  const [outra] = await sql`insert into casas (nome, agente_url, criada_por) values ('Outra casa', ${AGENTE}, ${A.id}) returning id`;
  await sql`insert into membros (casa_id, usuario_id, papel) values (${casa.id}, ${A.id}, 'dono'), (${casa.id}, ${B.id}, 'convidado'),
    (${casa.id}, ${C.id}, 'morador'), (${outra.id}, ${A.id}, 'dono')`;
  const a = cliente(A.token), b = cliente(B.token), c = cliente(C.token);

  console.log('antes de vincular');
  const t0 = await b(HUB, 'GET', `/api/casas/${casa.id}/token`);
  confere('token do hub nao vale num gravador sem vinculo', (await b(AGENTE, 'POST', '/api/hub/sessao', { token: t0.j.token })).status === 401);
  confere('needs-auth ainda sem hub', (await b(AGENTE, 'GET', '/api/needs-auth')).j?.hub === null);

  console.log('vincular');
  confere('morador nao pega token de vinculo', (await c(HUB, 'GET', `/api/casas/${casa.id}/vincular`)).status === 403);
  const salto = await a(HUB, 'GET', `/api/casas/${casa.id}/vincular`);
  const tv = fragmento(salto.location, 'vincular');
  confere('hub redireciona ao gravador com o token no #', salto.status === 302 && salto.location.startsWith(AGENTE + '/#vincular=') && !!tv);
  confere('vincular sem estar logado NO GRAVADOR e recusado', (await a(AGENTE, 'POST', '/api/hub/vincular', { token: tv })).status === 401);
  confere('senha do gravador', (await a(AGENTE, 'POST', '/api/login', { password: process.env.SENHA_AGENTE })).j?.ok === true);
  // o mesmo token apresentado com outro Host: como se fosse outro gravador
  // http.request e nao fetch: o fetch do Node pode ignorar o Host, e o teste
  // passaria sem testar nada
  const outroHost = await new Promise((res) => {
    const u = new URL(AGENTE + '/api/hub/vincular');
    const q = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST',
      headers: { 'content-type': 'application/json', host: 'outro-gravador.exemplo.com.br', cookie: a.cookieDe(AGENTE) } },
      (r) => { let d = ''; r.on('data', x => d += x); r.on('end', () => res({ status: r.statusCode, corpo: d })); });
    q.end(JSON.stringify({ token: tv }));
  });
  confere('token de vinculo emitido para outro gravador e recusado', outroHost.status === 400 && /nao para outro-gravador/.test(outroHost.corpo), outroHost.corpo.slice(0, 90));
  const v = await a(AGENTE, 'POST', '/api/hub/vincular', { token: tv });
  confere('dono vincula', v.j?.ok === true && v.j?.casa === casa.id, v.j?.error || '');
  const na = await b(AGENTE, 'GET', '/api/needs-auth');
  confere('gravador agora anuncia o hub (para o botao "Entrar com Google")', na.j?.hub?.casa === casa.id && na.j?.hub?.url === HUB);

  console.log('entrar sem senha');
  const tb = await b(HUB, 'GET', `/api/casas/${casa.id}/token`);
  const sb = await b(AGENTE, 'POST', '/api/hub/sessao', { token: tb.j.token });
  confere('convidado entra sem senha', sb.status === 200 && sb.j?.papel === 'convidado');
  confere('o mesmo token nao entra duas vezes', (await b(AGENTE, 'POST', '/api/hub/sessao', { token: tb.j.token })).status === 401);
  const tOutra = await a(HUB, 'GET', `/api/casas/${outra.id}/token`);
  confere('token de OUTRA casa do hub e recusado', (await a(AGENTE, 'POST', '/api/hub/sessao', { token: tOutra.j.token })).status === 401);
  const tc = await c(HUB, 'GET', `/api/casas/${casa.id}/token`);
  const partesT = tc.j.token.split('.');
  const carga = JSON.parse(Buffer.from(partesT[1], 'base64url'));
  const forjado = [partesT[0], Buffer.from(JSON.stringify(Object.assign(carga, { papel: 'dono' }))).toString('base64url'), partesT[2]].join('.');
  confere('token adulterado (morador -> dono) e recusado', (await c(AGENTE, 'POST', '/api/hub/sessao', { token: forjado })).status === 401);
  confere('morador entra sem senha', (await c(AGENTE, 'POST', '/api/hub/sessao', { token: (await c(HUB, 'GET', `/api/casas/${casa.id}/token`)).j.token })).j?.papel === 'morador');

  console.log('convidado: so o ao vivo');
  const stB = await b(AGENTE, 'GET', '/api/state?view=1');
  confere('ve o estado', stB.status === 200 && stB.j?.papel === 'convidado');
  confere('sem alertas nem quem esta em casa', stB.j?.events?.length === 0 && stB.j?.presence?.pessoas?.length === 0);
  const stBcheio = await b(AGENTE, 'GET', '/api/state');
  confere('sem ?view=1 continua recebendo a config enxuta', stBcheio.j?.config?.outBase === undefined);
  confere('gravacoes: 403', (await b(AGENTE, 'GET', '/api/recordings/cam1')).status === 403);
  confere('alertas: 403', (await b(AGENTE, 'GET', '/api/events')).status === 403);
  confere('mover camera: 403', (await b(AGENTE, 'POST', '/api/cameras/cam1/ptz', { command: 'DirectionUp' })).status === 403);
  const mt = await b(AGENTE, 'GET', '/api/media-token');
  confere('token de midia sai com o papel', mt.j?.papel === 'convidado');
  const baixar = await fetch(`${AGENTE}/api/t/${mt.j.token}/recordings/cam1/download?file=2026-09-18_10-00-00.mkv`);
  confere('gravacao pelo token de midia: 403 (nao contorna a regra)', baixar.status === 403);
  const foto = await fetch(`${AGENTE}/api/t/${mt.j.token}/cameras/cam1/snapshot`);
  confere('foto ao vivo pelo token de midia: passa da permissao', foto.status !== 403, `status ${foto.status}`);

  console.log('morador: ve tudo, nao configura');
  confere('gravacoes: 200', (await c(AGENTE, 'GET', '/api/recordings/cam1')).status === 200);
  confere('alertas: 200', (await c(AGENTE, 'GET', '/api/events')).status === 200);
  confere('mudar configuracao: 403', (await c(AGENTE, 'POST', '/api/settings', { retentionDays: 1 })).status === 403);
  confere('apagar camera: 403', (await c(AGENTE, 'DELETE', '/api/cameras/cam1')).status === 403);
  confere('desvincular: 403', (await c(AGENTE, 'DELETE', '/api/hub/vincular')).status === 403);

  console.log('desvincular');
  confere('dono desvincula', (await a(AGENTE, 'DELETE', '/api/hub/vincular')).j?.ok === true);
  confere('sessoes que vieram do hub caem junto', (await b(AGENTE, 'GET', '/api/state?view=1')).status === 401);
  confere('sessao por senha continua', (await a(AGENTE, 'GET', '/api/state?view=1')).status === 200);
} catch (e) {
  falhou++;
  console.log(`  ✗ o teste parou com erro: ${e.stack.split('\n').slice(0, 3).join(' | ')}`);
} finally {
  await sql`delete from casas where criada_por in (select id from usuarios where google_sub like ${'teste-v-%' + suf})`;
  await sql`delete from usuarios where google_sub like ${'teste-v-%' + suf}`;
  console.log(`\n${ok} ok, ${falhou} falha(s) · dados de teste apagados`);
  process.exit(falhou ? 1 : 0);
}
