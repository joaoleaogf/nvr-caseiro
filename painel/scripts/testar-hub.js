// Testa as regras do hub contra o banco de verdade, via `vercel dev` em :3000.
// Cria usuarios de teste com sessao direto no banco (o login no Google nao da
// para automatizar) e apaga tudo no fim.
//   set -a; . ./.env.local; set +a; node scripts/testar-hub.js
import { db } from '../api/_lib/db.js';
import { criarSessao } from '../api/_lib/sessao.js';
import { verificarTokenCasa } from '../api/_lib/jwt.js';

const BASE = 'http://localhost:3000';
const sql = db();
let ok = 0, falhou = 0;
const confere = (nome, cond, extra = '') => {
  if (cond) ok++; else falhou++;
  console.log(`  ${cond ? '✓' : '✗'} ${nome}${extra ? ' — ' + extra : ''}`);
};
async function req(metodo, rota, { quem, corpo, origem, semJson } = {}) {
  const h = {};
  if (quem) h.cookie = `hub_sessao=${quem.token}`;
  if (corpo !== undefined && !semJson) h['content-type'] = 'application/json';
  if (origem) h.origin = origem;
  const r = await fetch(BASE + rota, { method: metodo, headers: h, redirect: 'manual',
    body: corpo !== undefined ? JSON.stringify(corpo) : undefined });
  const texto = await r.text();
  let j = null; try { j = JSON.parse(texto); } catch (_) {}
  return { status: r.status, j, h: r.headers };
}

const sufixo = Date.now().toString(36);
async function usuario(nome) {
  const email = `${nome}-${sufixo}@teste.invalid`;
  const [u] = await sql`insert into usuarios (google_sub, email, nome) values (${'teste-' + nome + sufixo}, ${email}, ${nome}) returning id`;
  const s = await criarSessao(u.id, 'teste');
  return { id: u.id, email, token: s.token };
}

try {
  const A = await usuario('dono'), B = await usuario('convidado'), C = await usuario('estranho');

  console.log('sessao');
  confere('sem cookie -> 401', (await req('GET', '/api/eu')).status === 401);
  confere('com cookie -> lista vazia', (await req('GET', '/api/eu', { quem: A })).j?.casas?.length === 0);

  console.log('criar casa');
  confere('agente em http recusado', (await req('POST', '/api/casas', { quem: A, corpo: { nome: 'X', agenteUrl: 'http://1.2.3.4' } })).status === 400);
  confere('agente fora do dominio recusado (o CSP barraria)', (await req('POST', '/api/casas', { quem: A, corpo: { nome: 'X', agenteUrl: 'https://outro.example.com' } })).status === 400);
  confere('dominio parecido nao engana (exemplo.com.br.evil.com)', (await req('POST', '/api/casas', { quem: A, corpo: { nome: 'X', agenteUrl: 'https://exemplo.com.br.evil.com' } })).status === 400);
  confere('sem content-type JSON recusado', (await req('POST', '/api/casas', { quem: A, corpo: { nome: 'X' }, semJson: true })).status === 400);
  confere('origem de outro site recusada', (await req('POST', '/api/casas', { quem: A, corpo: { nome: 'X' }, origem: 'https://malicioso.example' })).status === 403);
  const nova = await req('POST', '/api/casas', { quem: A, corpo: { nome: 'Casa de teste', agenteUrl: 'https://teste-hub.exemplo.com.br/qualquer/caminho' } });
  confere('criada', nova.status === 201 && nova.j?.id);
  const id = nova.j.id;
  const vista = await req('GET', `/api/casas/${id}`, { quem: A });
  confere('dono ve a casa e e dono', vista.j?.meuPapel === 'dono');
  confere('endereco do agente vira so a origem', vista.j?.agenteUrl === 'https://teste-hub.exemplo.com.br', vista.j?.agenteUrl);
  confere('estranho recebe 404 (nao descobre que existe)', (await req('GET', `/api/casas/${id}`, { quem: C })).status === 404);
  confere('id que nao e uuid -> 404', (await req('GET', '/api/casas/../../etc', { quem: A })).status === 404);

  console.log('convite');
  const conv = await req('POST', `/api/casas/${id}/convites`, { quem: A, corpo: { email: B.email.toUpperCase(), papel: 'convidado' } });
  confere('dono convida (e-mail normalizado)', conv.status === 201 && /\/convite\?c=/.test(conv.j?.link || ''));
  const codigo = conv.j.codigo;
  const publico = await req('GET', `/api/convites/${codigo}`);
  confere('ver convite sem login', publico.status === 200 && publico.j?.valido && publico.j?.casa === 'Casa de teste');
  confere('estranho nao aceita convite de outro e-mail', (await req('POST', `/api/convites/${codigo}/aceitar`, { quem: C, corpo: {} })).status === 403);
  confere('convidado aceita', (await req('POST', `/api/convites/${codigo}/aceitar`, { quem: B, corpo: {} })).status === 200);
  confere('mesmo convite de novo -> 410', (await req('POST', `/api/convites/${codigo}/aceitar`, { quem: B, corpo: {} })).status === 410);
  const euB = await req('GET', '/api/eu', { quem: B });
  confere('convidado ve a casa como convidado', euB.j?.casas?.[0]?.papel === 'convidado');
  confere('convidado nao convida', (await req('POST', `/api/casas/${id}/convites`, { quem: B, corpo: { email: 'x@y.invalid' } })).status === 403);
  confere('convidar quem ja e da casa -> 409', (await req('POST', `/api/casas/${id}/convites`, { quem: A, corpo: { email: B.email } })).status === 409);

  console.log('link de grupo (sem e-mail)');
  // gente nova so para esta parte: C continua estranho para os testes de baixo
  const G1 = await usuario('grupo1'), G2 = await usuario('grupo2'), G3 = await usuario('grupo3');
  confere('link de grupo nao pode dar papel de dono', (await req('POST', `/api/casas/${id}/convites`, { quem: A, corpo: { papel: 'dono' } })).status === 400);
  const lk = await req('POST', `/api/casas/${id}/convites`, { quem: A, corpo: { email: '', papel: 'morador' } });
  confere('dono gera link sem e-mail', lk.status === 201 && /\/convite\?c=/.test(lk.j?.link || ''));
  const pub = await req('GET', `/api/convites/${lk.j.codigo}`);
  confere('pagina do link nao expoe e-mail nenhum', pub.j?.email === null && pub.j?.valido === true);
  const jaEra = await req('POST', `/api/convites/${lk.j.codigo}/aceitar`, { quem: B, corpo: {} });
  confere('quem ja e da casa so e levado para ela', jaEra.status === 200 && jaEra.j?.jaEra === true);
  const entradas = await Promise.all([G1, G2].map(u => req('POST', `/api/convites/${lk.j.codigo}/aceitar`, { quem: u, corpo: {} })));
  confere('varias pessoas entram pelo mesmo link (ate ao mesmo tempo)', entradas.every(r => r.status === 200), entradas.map(r => r.status).join('/'));
  confere('entram com o papel do link', (await req('GET', '/api/eu', { quem: G2 })).j?.casas?.[0]?.papel === 'morador');
  const vistaDono = await req('GET', `/api/casas/${id}`, { quem: A });
  const noPainel = vistaDono.j?.convites?.find(c => c.codigo === lk.j.codigo);
  confere('link continua na lista do dono, contando quem entrou', noPainel?.usos === 2, `usos=${noPainel?.usos}`);
  confere('aceitar de novo nao conta duas vezes', (await req('POST', `/api/convites/${lk.j.codigo}/aceitar`, { quem: G1, corpo: {} })).j?.jaEra === true);
  confere('dono tira quem entrou pelo link', (await req('DELETE', `/api/casas/${id}/membros/${G1.id}`, { quem: A })).status === 200);
  confere('dono encerra o link', (await req('DELETE', `/api/casas/${id}/convites/${lk.j.codigo}`, { quem: A })).status === 200);
  confere('link encerrado: 410', (await req('POST', `/api/convites/${lk.j.codigo}/aceitar`, { quem: G3, corpo: {} })).status === 410);
  confere('quem entrou antes continua', (await req('GET', `/api/casas/${id}/token`, { quem: G2 })).status === 200);

  console.log('token para o agente');
  const t = await req('GET', `/api/casas/${id}/token`, { quem: B });
  const chaves = await req('GET', '/api/jwks');
  let carga = null, erro = '';
  try { carga = verificarTokenCasa(t.j.token, chaves.j.keys[0], { aud: 'nvr-agente', iss: BASE }); } catch (e) { erro = e.message; }
  confere('token confere com a chave publica do /api/jwks', !!carga, erro);
  confere('token leva casa e papel', carga?.casa === id && carga?.papel === 'convidado' && carga?.sub === B.id);
  confere('token vale 10 min', carga && carga.exp - carga.iat === 600);
  const adulterado = t.j.token.replace(/\.([^.]+)\./, (_, p) => '.' + Buffer.from(JSON.stringify(Object.assign(JSON.parse(Buffer.from(p, 'base64url')), { papel: 'dono' }))).toString('base64url') + '.');
  let aceitouAdulterado = true; try { verificarTokenCasa(adulterado, chaves.j.keys[0], { aud: 'nvr-agente', iss: BASE }); } catch (_) { aceitouAdulterado = false; }
  confere('token adulterado (convidado -> dono) e recusado', !aceitouAdulterado);
  confere('estranho nao pega token', (await req('GET', `/api/casas/${id}/token`, { quem: C })).status === 404);

  console.log('sempre um dono');
  confere('unico dono nao se rebaixa', (await req('PATCH', `/api/casas/${id}/membros/${A.id}`, { quem: A, corpo: { papel: 'morador' } })).status === 409);
  confere('unico dono nao sai', (await req('DELETE', `/api/casas/${id}/membros/${A.id}`, { quem: A })).status === 409);
  confere('convidado nao tira ninguem', (await req('DELETE', `/api/casas/${id}/membros/${A.id}`, { quem: B })).status === 403);
  confere('dono promove o convidado', (await req('PATCH', `/api/casas/${id}/membros/${B.id}`, { quem: A, corpo: { papel: 'dono' } })).status === 200);
  confere('agora o primeiro dono pode sair', (await req('DELETE', `/api/casas/${id}/membros/${A.id}`, { quem: A })).status === 200);
  confere('quem saiu nao ve mais', (await req('GET', `/api/casas/${id}`, { quem: A })).status === 404);

  console.log('login (ida ao Google)');
  const ida = await req('GET', '/api/auth/google/login?volta=//malicioso.example');
  const loc = ida.h.get('location') || '';
  const q = new URL(loc).searchParams;
  confere('redireciona ao Google', ida.status === 302 && loc.startsWith('https://accounts.google.com/'));
  confere('com PKCE S256, nonce e state', q.get('code_challenge_method') === 'S256' && q.get('nonce') && q.get('state'));
  confere('redirect_uri e o cadastrado', q.get('redirect_uri') === `${BASE}/api/auth/google/callback`);
  const temp = /hub_oauth=([^;]+)/.exec(ida.h.get('set-cookie') || '')[1];
  const dados = JSON.parse(Buffer.from(decodeURIComponent(temp), 'base64url'));
  confere('volta para outro site e trocada por /casas', dados.volta === '/casas', dados.volta);
  const volta = await fetch(`${BASE}/api/auth/google/callback?code=x&state=errado`, { redirect: 'manual', headers: { cookie: `hub_oauth=${temp}` } });
  confere('state trocado -> volta ao /entrar com erro', volta.status === 302 && (volta.headers.get('location') || '').startsWith('/entrar?erro='));

  console.log('excluir');
  confere('o novo dono exclui a casa', (await req('DELETE', `/api/casas/${id}`, { quem: B })).status === 200);
  const resto = await sql`select (select count(*) from membros where casa_id = ${id})::int as m, (select count(*) from convites where casa_id = ${id})::int as c`;
  confere('membros e convites foram junto', resto[0].m === 0 && resto[0].c === 0);
} catch (e) {
  // sem isto uma excecao no meio pulava o resto e o placar dizia "0 falhas"
  falhou++;
  console.log(`  ✗ o teste parou com erro: ${e.stack.split('\n').slice(0, 3).join(' | ')}`);
} finally {
  // casas primeiro: apagar so os usuarios deixava a casa orfa (sem membro nenhum)
  // quando o teste parava antes do passo de excluir
  await sql`delete from casas where criada_por in (select id from usuarios where google_sub like ${'teste-%' + sufixo})`;
  await sql`delete from usuarios where google_sub like ${'teste-%' + sufixo}`;
  console.log(`\n${ok} ok, ${falhou} falha(s) · usuarios de teste apagados`);
  process.exit(falhou ? 1 : 0);
}
