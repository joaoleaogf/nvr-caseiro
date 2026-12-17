// Telas do hub: entrar, minhas casas e convite. A pagina diz quem ela e em
// <body data-pagina>; o resto e o mesmo arquivo.
const $ = (s, r = document) => r.querySelector(s);
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PAPEL = { dono: 'Dono', morador: 'Morador', convidado: 'Convidado' };

async function api(caminho, { metodo = 'GET', corpo } = {}) {
  const r = await fetch(`/api/${caminho}`, {
    method: metodo, credentials: 'same-origin',
    headers: corpo !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: corpo !== undefined ? JSON.stringify(corpo) : undefined
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.erro || `erro ${r.status}`); e.status = r.status; throw e; }
  return j;
}

let toastT = null;
function toast(msg) {
  const t = $('#toast'); if (!t) return;
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 3500);
}
const entrarUrl = (volta) => `/entrar?volta=${encodeURIComponent(volta || location.pathname + location.search)}`;

function avatar(el, u) {
  if (u.foto) el.outerHTML = `<img class="avatar" src="${esc(u.foto)}" alt="" referrerpolicy="no-referrer">`;
  else el.textContent = (u.nome || u.email || '?').trim()[0].toUpperCase();
}

// ---- entrar -------------------------------------------------------------------
function paginaEntrar() {
  const q = new URLSearchParams(location.search);
  const volta = q.get('volta');
  if (volta) $('#btnGoogle').href = `/api/auth/google/login?volta=${encodeURIComponent(volta)}`;
  if (q.get('erro')) { $('#erro').textContent = `Não deu certo: ${q.get('erro')}.`; $('#erro').hidden = false; }
  // ja logado? segue direto
  api('eu').then(() => { location.replace(volta || '/casas'); }).catch(() => {});
}

// ---- convite ------------------------------------------------------------------
async function paginaConvite() {
  const codigo = new URLSearchParams(location.search).get('c') || '';
  const cartao = $('#cartao');
  let c;
  try { c = await api(`convites/${encodeURIComponent(codigo)}`); }
  catch (e) { cartao.innerHTML = `<h1>Convite não encontrado</h1><p class="sub">Confira o link com quem te convidou.</p>`; return; }

  const topo = `<h1>${esc(c.casa)}</h1>
    <p class="sub">${esc(c.por || 'Alguém')} convidou ${c.email ? `<b>${esc(c.email)}</b>` : 'você'} para entrar como <b>${esc(PAPEL[c.papel] || c.papel)}</b>.</p>`;
  if (!c.valido) {
    cartao.innerHTML = topo + `<p class="erro">${c.aceito ? 'Este convite já foi usado.' : 'Este convite venceu.'} Peça um novo.</p>`;
    return;
  }
  if (!c.logado) {
    cartao.innerHTML = topo + `<a class="btn btn-google" href="${esc(entrarUrl())}">Entrar com Google para aceitar</a>
      ${c.email ? `<p class="aviso pequeno">Use a conta Google de <b>${esc(c.email)}</b>.</p>` : ''}`;
    return;
  }
  if (c.email && c.logado.email.toLowerCase() !== c.email.toLowerCase()) {
    cartao.innerHTML = topo + `<p class="erro">Você entrou como <b>${esc(c.logado.email)}</b>, mas o convite é para <b>${esc(c.email)}</b>.</p>
      <button type="button" id="btnTrocar" class="btn">Entrar com outra conta</button>`;
    $('#btnTrocar').addEventListener('click', async () => { await api('auth/sair', { metodo: 'POST', corpo: {} }).catch(() => {}); location.href = entrarUrl(); });
    return;
  }
  cartao.innerHTML = topo + `<button type="button" id="btnAceitar" class="btn btn-lamp">Aceitar e abrir</button><p id="erroAceite" class="erro pequeno" hidden></p>`;
  $('#btnAceitar').addEventListener('click', async (ev) => {
    ev.target.disabled = true;
    try { const r = await api(`convites/${encodeURIComponent(codigo)}/aceitar`, { metodo: 'POST', corpo: {} }); location.href = `/casas#${r.casa}`; }
    catch (e) { $('#erroAceite').textContent = e.message; $('#erroAceite').hidden = false; ev.target.disabled = false; }
  });
}

// ---- minhas casas -----------------------------------------------------------------
let eu = null;
async function paginaCasas() {
  try { eu = await api('eu'); }
  catch (e) { if (e.status === 401) { location.replace(entrarUrl()); return; } throw e; }
  $('#email').textContent = eu.usuario.email;
  avatar($('#avatar'), eu.usuario);
  $('#btnSair').addEventListener('click', async () => { await api('auth/sair', { metodo: 'POST', corpo: {} }).catch(() => {}); location.href = '/entrar'; });
  $('#btnNova').addEventListener('click', () => { $('#formNova').hidden = false; $('#formNova').nome.focus(); });
  $('#btnNovaCancelar').addEventListener('click', () => { $('#formNova').hidden = true; });
  $('#formNova').addEventListener('submit', criarCasa);
  $('#btnVoltar').addEventListener('click', () => { history.pushState(null, '', '/casas'); mostrar(); });
  window.addEventListener('popstate', mostrar);
  window.addEventListener('hashchange', mostrar);
  ligarCasa();
  mostrar();
}

function mostrar() {
  const id = location.hash.slice(1);
  $('#vistaLista').hidden = !!id;
  $('#vistaCasa').hidden = !id;
  if (id) abrirCasa(id); else desenharLista();
}

function desenharLista() {
  const alvo = $('#listaCasas');
  if (!eu.casas.length) {
    alvo.innerHTML = `<div class="vazio">Você ainda não tem nenhuma casa.<br>Crie uma — ou peça a quem já tem para te convidar.</div>`;
    return;
  }
  alvo.innerHTML = eu.casas.map(c => `<button type="button" class="casa" data-casa="${esc(c.id)}">
      <span class="chip ${c.papel === 'dono' ? 'dono' : ''}">${esc(PAPEL[c.papel])}</span>
      <span class="nome">${esc(c.nome)}</span>
      <span class="meta">${c.membros} pessoa${c.membros === 1 ? '' : 's'} · ${c.agenteUrl ? 'gravador ligado' : 'sem gravador'}</span>
    </button>`).join('');
}

async function criarCasa(ev) {
  ev.preventDefault();
  const f = ev.target;
  try {
    const r = await api('casas', { metodo: 'POST', corpo: { nome: f.nome.value } });
    eu = await api('eu');
    f.reset(); f.hidden = true;
    location.hash = r.id;
  } catch (e) { toast(e.message); }
}

// Liga os eventos da tela de uma casa uma vez; o conteudo muda por casa.
let casa = null;
function ligarCasa() {
  $('#listaCasas').addEventListener('click', (e) => {
    const b = e.target.closest('[data-casa]');
    if (b) location.hash = b.dataset.casa;
  });
  $('#formConfig').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`casas/${casa.id}`, { metodo: 'PATCH', corpo: { nome: e.target.nome.value, agenteUrl: e.target.agenteUrl.value.trim() || null } });
      eu = await api('eu'); toast('Salvo'); abrirCasa(casa.id);
    } catch (err) { toast(err.message); }
  });
  $('#formConvite').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      const r = await api(`casas/${casa.id}/convites`, { metodo: 'POST', corpo: { email: f.email.value, papel: f.papel.value } });
      const box = $('#novoConvite');
      box.hidden = false;
      box.innerHTML = `<div class="link-convite"><code>${esc(r.link)}</code>
        <button type="button" class="btn" data-copiar="${esc(r.link)}">${navigator.share ? 'Enviar' : 'Copiar'}</button></div>`;
      f.email.value = '';
      await recarregarCasa();
    } catch (err) { toast(err.message); }
  });
  $('#vistaCasa').addEventListener('click', async (e) => {
    const copiar = e.target.closest('[data-copiar]');
    if (copiar) {
      const link = copiar.dataset.copiar;
      // no celular, a folha de compartilhar do sistema (WhatsApp etc.) e o caminho natural
      if (navigator.share) { navigator.share({ title: `Convite: ${casa.nome}`, url: link }).catch(() => {}); return; }
      try { await navigator.clipboard.writeText(link); toast('Link copiado'); } catch (_) { toast('Não consegui copiar; selecione o link'); }
      return;
    }
    const cancelar = e.target.closest('[data-cancelar]');
    if (cancelar) { await acao(() => api(`casas/${casa.id}/convites/${cancelar.dataset.cancelar}`, { metodo: 'DELETE' }), 'Convite cancelado'); return; }
    const tirar = e.target.closest('[data-tirar]');
    if (tirar) {
      const m = casa.membros.find(x => x.id === tirar.dataset.tirar);
      if (!confirm(`Tirar ${m.nome || m.email} da casa?`)) return;
      await acao(() => api(`casas/${casa.id}/membros/${m.id}`, { metodo: 'DELETE' }), 'Removido');
    }
  });
  $('#vistaCasa').addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-papel]');
    if (!sel) return;
    await acao(() => api(`casas/${casa.id}/membros/${sel.dataset.papel}`, { metodo: 'PATCH', corpo: { papel: sel.value } }), 'Papel alterado');
  });
  $('#btnSairCasa').addEventListener('click', async () => {
    if (!confirm(`Sair de "${casa.nome}"? Você perde o acesso até ser convidado de novo.`)) return;
    try { await api(`casas/${casa.id}/membros/${eu.usuario.id}`, { metodo: 'DELETE' }); eu = await api('eu'); location.hash = ''; }
    catch (err) { toast(err.message); }
  });
  $('#btnExcluir').addEventListener('click', async () => {
    const digitado = prompt(`Isto apaga a casa para todo mundo. Para confirmar, digite o nome dela:\n${casa.nome}`);
    if (digitado == null) return;
    if (digitado.trim() !== casa.nome) { toast('O nome não confere; nada foi apagado'); return; }
    try { await api(`casas/${casa.id}`, { metodo: 'DELETE' }); eu = await api('eu'); location.hash = ''; toast('Casa excluída'); }
    catch (err) { toast(err.message); }
  });
}

async function acao(fn, ok) {
  try { await fn(); toast(ok); await recarregarCasa(); } catch (e) { toast(e.message); await recarregarCasa(); }
}
async function recarregarCasa() { if (casa) await abrirCasa(casa.id); }

async function abrirCasa(id) {
  try { casa = await api(`casas/${encodeURIComponent(id)}`); }
  catch (e) { toast(e.message); location.hash = ''; return; }
  const dono = casa.meuPapel === 'dono';
  $('#casaNome').textContent = casa.nome;
  $('#btnAbrir').href = `/?casa=${casa.id}`;
  $('#btnAbrir').hidden = !casa.agenteUrl;
  $('#casaSemAgente').hidden = !!casa.agenteUrl;
  // "Configuracoes, abaixo" so existe para o dono: para os outros, diz a quem pedir
  const donos = casa.membros.filter(m => m.papel === 'dono' && !m.voce).map(m => m.nome || m.email);
  $('#casaSemAgente').innerHTML = dono
    ? 'Esta casa ainda não tem um gravador ligado. Informe o endereço dele em <b>Configurações</b>, abaixo.'
    : `Esta casa ainda não tem um gravador ligado. Peça a ${esc(donos.join(' ou ') || 'quem é dono')} para configurar — depois é só voltar aqui.`;
  $('#formConvite').hidden = !dono;
  $('#formConfig').hidden = !dono;
  $('#btnExcluir').hidden = !dono;
  if (dono) { $('#formConfig').nome.value = casa.nome; $('#formConfig').agenteUrl.value = casa.agenteUrl || ''; }
  $('#btnVincular').hidden = !(dono && casa.agenteUrl);
  $('#avisoVincular').hidden = !(dono && casa.agenteUrl);
  $('#btnVincular').href = `/api/casas/${casa.id}/vincular`;

  $('#membros').innerHTML = casa.membros.map(m => `<div class="membro">
      ${m.foto ? `<img class="avatar" src="${esc(m.foto)}" alt="" referrerpolicy="no-referrer">` : `<span class="avatar">${esc((m.nome || m.email)[0].toUpperCase())}</span>`}
      <div class="quem-e"><div class="nome">${esc(m.nome || m.email)}${m.voce ? ' <span class="muted">(você)</span>' : ''}</div>
        <div class="email">${esc(m.email)}</div></div>
      <div class="acoes">${dono
        ? `<select data-papel="${esc(m.id)}" aria-label="Papel de ${esc(m.nome || m.email)}">${Object.entries(PAPEL).map(([k, v]) => `<option value="${k}" ${k === m.papel ? 'selected' : ''}>${v}</option>`).join('')}</select>
           ${m.voce ? '' : `<button type="button" class="btn btn-texto" data-tirar="${esc(m.id)}">Tirar</button>`}`
        : `<span class="chip ${m.papel === 'dono' ? 'dono' : ''}">${esc(PAPEL[m.papel])}</span>`}</div>
    </div>`).join('');

  $('#pendentes').innerHTML = casa.convites.length
    ? `<p class="aviso pequeno">Esperando aceitar:</p>` + casa.convites.map(c => `<div class="membro">
        <span class="avatar">✉</span>
        <div class="quem-e"><div class="nome">${c.email ? esc(c.email) : 'Link do grupo'}</div><div class="email">${esc(PAPEL[c.papel])}${c.email ? '' : ` · ${c.usos} ${c.usos === 1 ? 'pessoa entrou' : 'pessoas entraram'}`} · vence ${new Date(c.expiraEm).toLocaleDateString('pt-BR')}</div></div>
        <div class="acoes"><button type="button" class="btn btn-texto" data-copiar="${esc(location.origin + '/convite?c=' + c.codigo)}">Link</button>
        <button type="button" class="btn btn-texto" data-cancelar="${esc(c.codigo)}">${c.email ? 'Cancelar' : 'Encerrar link'}</button></div></div>`).join('')
    : '';
}

// ---- partida -------------------------------------------------------------------
const pagina = document.body.dataset.pagina;
if (pagina === 'entrar') paginaEntrar();
else if (pagina === 'convite') paginaConvite();
else if (pagina === 'casas') paginaCasas();
