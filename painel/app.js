// Painel das cameras de casa (estatico, na Vercel). Conversa com o servidor do PC
// pelo Cloudflare Tunnel: API com cookie, ao vivo por WebSocket (MSE) ou HLS no
// iPhone antigo, microfone por WebSocket (PCM 16 bits 8 kHz).
// A tela e o video; o resto flutua por cima. Nas gravacoes, a barra de baixo e uma
// tira de quadros (miniaturas do servidor) que se arrasta como num editor de video.

// Qual gravador abrir. Quem responde e o hub (mesmo site, /api/eu): ele sabe
// quais casas esta pessoa pode ver e o endereco do gravador de cada uma.
// `?api=` pula o hub -- e o caminho dos testes locais e de quem roda sem hub.
let API = '';
let WS_API = '';
let CASA = null;   // { id, nome, papel } quando veio pelo hub
// Servido pelo proprio gravador (em casa, ou pelo tunel dele): a API e a mesma
// origem e nao ha hub no meio. O gravador marca o <html> ao entregar a pagina.
const LOCAL = document.documentElement.dataset.local === '1';
let HUB_LOCAL = null;   // { url, casa, casaNome } se este gravador esta vinculado

async function resolverCasa() {
  if (LOCAL) {
    definirApi(location.origin);
    await saltoDoHub();
    const na = await fetch('/api/needs-auth', { credentials: 'include' }).then(r => r.json()).catch(() => ({}));
    HUB_LOCAL = na.hub || null;
    if (HUB_LOCAL) {
      $('#btnLoginGoogle').href = `${HUB_LOCAL.url}/api/casas/${encodeURIComponent(HUB_LOCAL.casa)}/entrar`;
      $('#loginHub').hidden = false;
    }
    return true;
  }
  const q = new URLSearchParams(location.search);
  const fixo = q.get('api');
  if (fixo) {
    try { localStorage.setItem('nvr.api', fixo); } catch (_) {}
    return definirApi(fixo);
  }
  let pedida = q.get('casa');
  try { if (!pedida) pedida = localStorage.getItem('nvr.casa'); } catch (_) {}
  let r;
  try { r = await fetch('/api/eu', { credentials: 'same-origin' }); } catch (_) { r = null; }
  if (r && r.status === 401) {
    location.replace(`/entrar?volta=${encodeURIComponent(location.pathname + location.search + location.hash)}`);
    return false;
  }
  if (!r || !r.ok) {
    // hub fora do ar: o endereco da ultima vez ainda leva ao gravador
    let salvo = null;
    try { salvo = localStorage.getItem('nvr.api'); } catch (_) {}
    return definirApi(salvo || 'https://nvr.exemplo.com.br');
  }
  const { casas } = await r.json();
  let c = casas.find(x => x.id === pedida);
  if (!c && casas.length === 1) c = casas[0];
  if (!c) { location.replace('/casas'); return false; }                 // nenhuma, ou escolher
  if (!c.agenteUrl) { location.replace(`/casas#${c.id}`); return false; } // casa sem gravador
  try { localStorage.setItem('nvr.casa', c.id); localStorage.setItem('nvr.api', c.agenteUrl); } catch (_) {}
  CASA = c;
  return definirApi(c.agenteUrl);
}
// Login do Google -> sessao no gravador, sem senha. O hub da um token de 10
// min (uso unico); o gravador confere assinatura, casa e papel. Se o gravador
// ainda nao foi vinculado a casa, isto falha e sobra o login por senha.
let trocaEmCurso = null;
function entrarNoGravador() {
  if (!CASA) return Promise.resolve(false);
  if (trocaEmCurso) return trocaEmCurso;
  trocaEmCurso = (async () => {
    try {
      const t = await fetch(`/api/casas/${encodeURIComponent(CASA.id)}/token`, { credentials: 'same-origin' });
      if (!t.ok) return false;
      const { token } = await t.json();
      const r = await fetch(`${API}/api/hub/sessao`, { method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
      return r.ok;
    } catch (_) { return false; } finally { setTimeout(() => { trocaEmCurso = null; }, 0); }
  })();
  return trocaEmCurso;
}

// Dois saltos chegam do hub pelo fragmento da URL (#...), que o navegador nao
// manda ao servidor -- o token nao passa por log nenhum no caminho:
//   #hub=<token>       entrar sem senha (login Google): vira uma sessao aqui
//   #vincular=<token>  o dono ligando este gravador a uma casa do hub (uma vez)
async function saltoDoHub() {
  const h = new URLSearchParams(location.hash.slice(1));
  const entrar = h.get('hub'), vincular = h.get('vincular');
  if (!entrar && !vincular) return;
  history.replaceState(null, '', location.pathname + location.search);   // tira o token da barra
  if (vincular) { try { sessionStorage.setItem('nvr.vincular', vincular); } catch (_) {} return; }
  const r = await fetch('/api/hub/sessao', { method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: entrar }) })
    .then(x => x.json()).catch(() => ({}));
  if (!r.ok) $('#loginError').textContent = `O login pelo Google não valeu aqui: ${r.error || 'erro'}.`;
}

// Vincular pede o dono autenticado AQUI (senha do gravador ou rede de casa): e
// isso que impede alguem de apontar a propria casa do hub para este gravador.
async function vinculoPendente() {
  let tk = null;
  try { tk = sessionStorage.getItem('nvr.vincular'); } catch (_) {}
  if (!tk) return;
  let casa = '?';
  try { casa = JSON.parse(atob(tk.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).casaNome || '?'; } catch (_) {}
  if (!confirm(`Vincular este gravador à casa "${casa}"?\n\nDepois disso, quem é desta casa no hub entra com a conta Google, sem a senha do gravador.`)) return;
  try { sessionStorage.removeItem('nvr.vincular'); } catch (_) {}
  try {
    const r = await api('hub/vincular', { method: 'POST', body: { token: tk } });
    toast(`Gravador vinculado à casa “${r.casaNome || casa}”`);
    HUB_LOCAL = { url: r.url || HUB_LOCAL && HUB_LOCAL.url, casa: r.casa, casaNome: r.casaNome };
  } catch (ex) { alert(`Não consegui vincular: ${ex.message}`); }
}

function definirApi(url) {
  API = String(url).replace(/\/$/, '');
  WS_API = API.replace(/^http/, 'ws');
  return true;
}
const $ = (sel, root = document) => root.querySelector(sel);

// ---- API -------------------------------------------------------------------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function api(path, opcoes = {}) {
  const { method = 'GET', body } = opcoes;
  let res;
  try {
    res = await fetch(`${API}/api/${path}`, {
      method,
      credentials: 'include',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (_) {
    throw new HttpError(0, 'Sem conexão com o PC de casa. Verifique a internet ou se o PC está ligado.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== 'login') {
    // sessao do gravador venceu (dura 2 h): com login do Google, renova sozinho
    // uma vez antes de cair na tela de senha
    if (!opcoes.renovou && await entrarNoGravador()) return api(path, Object.assign({}, opcoes, { renovou: true }));
    showLogin(); throw new HttpError(401, 'Entre de novo para continuar.');
  }
  if (!res.ok) throw new HttpError(res.status, data.error || `O servidor respondeu ${res.status}.`);
  return data;
}

// Token curto para midia (HLS, foto, miniaturas): vai no caminho da URL.
let token = null;
async function mediaUrl(path) {
  if (!token || token.exp - Date.now() < 5 * 60e3) {
    const r = await api('media-token');
    token = { value: r.token, exp: Date.now() + r.ttlMs };
  }
  return `${API}/api/t/${token.value}/${path}`;
}

let toastTimer = null;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

function stageMsg(msg) {
  $('#stageMsg').textContent = msg;
  $('#stageMsg').hidden = !msg;
}

// ---- ao vivo ----------------------------------------------------------------
const CODECS = ['avc1.640029', 'avc1.64002A', 'avc1.640033', 'hvc1.1.6.L153.B0', 'mp4a.40.2', 'mp4a.40.5', 'flac', 'opus'];

class LivePlayer {
  constructor(video, onMessage) {
    this.video = video;
    this.onMessage = onMessage;
    this.ws = null;
    this.retry = null;
    this.active = false;
  }

  async open(camId, stream) {
    this.close();
    Object.assign(this, { camId, stream, active: true });
    this.onMessage('Conectando…');
    const MS = window.ManagedMediaSource || window.MediaSource;
    if (MS) return this._mse(MS);
    if (this.video.canPlayType('application/vnd.apple.mpegurl')) {
      this.video.src = await mediaUrl(`cameras/${camId}/hls/stream.m3u8?stream=${stream}`);
      this.video.addEventListener('playing', () => this.onMessage(''), { once: true });
      this.video.play().catch(() => {});
      return;
    }
    this.onMessage('Este navegador não consegue tocar o vídeo ao vivo.');
  }

  _mse(MS) {
    const video = this.video;
    const managed = MS === window.ManagedMediaSource;
    const ms = new MS();
    const ws = this.ws = new WebSocket(`${WS_API}/api/cameras/${this.camId}/live?stream=${this.stream}`);
    ws.binaryType = 'arraybuffer';
    let sb = null;
    const queue = [];
    const pump = () => {
      if (!sb || sb.updating || !queue.length) return;
      try { sb.appendBuffer(queue.shift()); } catch (_) { queue.length = 0; }
    };

    ms.addEventListener('sourceopen', () => {
      if (!managed) URL.revokeObjectURL(video.src);
      const codecs = CODECS.filter(c => MS.isTypeSupported(`video/mp4; codecs="${c}"`)).join();
      const send = () => ws.send(JSON.stringify({ type: 'mse', value: codecs }));
      if (ws.readyState === WebSocket.OPEN) send(); else ws.addEventListener('open', send, { once: true });
    }, { once: true });

    if (managed) { video.disableRemotePlayback = true; video.srcObject = ms; }
    else { video.srcObject = null; video.src = URL.createObjectURL(ms); }

    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'mse' && !sb) {
          sb = ms.addSourceBuffer(msg.value);
          sb.mode = 'segments';
          sb.addEventListener('updateend', () => { this._keepLive(sb, ms); pump(); });
        } else if (msg.type === 'error') {
          this.onMessage('A câmera não respondeu. Tentando de novo…');
        }
        return;
      }
      queue.push(ev.data);
      pump();
    };
    ws.onclose = () => {
      if (this.active && this.ws === ws) {
        this.onMessage('Conexão perdida. Tentando de novo…');
        this.retry = setTimeout(() => this.open(this.camId, this.stream), 3000);
      }
    };
    video.addEventListener('playing', () => this.onMessage(''), { once: true });
    video.play().catch(() => {});
  }

  // Mantem so os ultimos 5s no buffer e acelera se ficar para tras (como o go2rtc).
  _keepLive(sb, ms) {
    if (sb.updating || !sb.buffered.length) return;
    const end = sb.buffered.end(sb.buffered.length - 1);
    const start0 = sb.buffered.start(0);
    const keep = end - 5;
    if (keep > start0) {
      try { sb.remove(start0, keep); } catch (_) {}
      if (ms.setLiveSeekableRange) { try { ms.setLiveSeekableRange(keep, end); } catch (_) {} }
    }
    const v = this.video;
    if (v.currentTime < keep) v.currentTime = keep;
    const gap = end - v.currentTime;
    v.playbackRate = Math.min(2, Math.max(0.1, gap));
  }

  close() {
    this.active = false;
    clearTimeout(this.retry);
    if (this.ws) { this.ws.onclose = null; this.ws.close(); this.ws = null; }
    this.video.removeAttribute('src');
    this.video.srcObject = null;
    this.video.load();
  }
}

// ---- mosaico: todas as cameras de uma vez ---------------------------------------
// Ate 4, sempre em SD (quatro HD pelo tunel travariam o celular e a banda de
// casa). Cada quadro e um LivePlayer proprio; tocar num abre so aquela camera.
const MOSAICO_MAX = 4;
const mosaico = { on: false, players: [] };
function abrirMosaico() {
  if (!state.cameras.length) return;
  fecharMosaico(null, false);
  live.close();
  talk.stop();
  $('#ptzPanel').hidden = true;
  $('#setPanel').hidden = true;
  const box = $('#mosaico');
  const cams = state.cameras.slice(0, MOSAICO_MAX);
  box.dataset.n = String(cams.length);
  box.innerHTML = cams.map(c => `<button type="button" class="mos-tile" data-cam="${escapa(c.id)}" aria-label="Abrir ${escapa(c.name)}">
      <video muted playsinline autoplay></video>
      <span class="mos-nome">${escapa(c.name)}</span><span class="mos-msg"></span></button>`).join('');
  mosaico.players = [...box.querySelectorAll('.mos-tile')].map(tile => {
    const msg = tile.querySelector('.mos-msg');
    const id = tile.dataset.cam;
    if (emPrivacidade(id)) { msg.textContent = '🔒 privacidade'; return null; }
    const p = new LivePlayer(tile.querySelector('video'), (t) => { msg.textContent = t; });
    p.open(id, 1);
    return p;
  });
  mosaico.on = true;
  box.hidden = false;
  $('#liveVideo').hidden = true;
  $('#app').dataset.mosaico = '1';
  $('#btnMosaico').setAttribute('aria-pressed', 'true');
  $('#camName').textContent = 'Todas';
  stageMsg('');
  history.replaceState(null, '', '#mosaico');
}
function fecharMosaico(camId, voltar = true) {
  if (!mosaico.on) return;
  mosaico.players.forEach(p => p && p.close());
  mosaico.players = [];
  mosaico.on = false;
  $('#mosaico').hidden = true;
  $('#mosaico').innerHTML = '';
  delete $('#app').dataset.mosaico;
  $('#btnMosaico').setAttribute('aria-pressed', 'false');
  if (location.hash === '#mosaico') history.replaceState(null, '', location.pathname + location.search);
  if (voltar && state.tab === 'live') {
    $('#liveVideo').hidden = false;
    selectCamera(camId || state.selected);
  }
}
$('#btnMosaico').addEventListener('click', () => { if (mosaico.on) fecharMosaico(); else abrirMosaico(); });
$('#mosaico').addEventListener('click', (e) => {
  const t = e.target.closest('.mos-tile');
  if (!t) return;
  e.stopPropagation();   // nao e o toque do palco (que esconde os controles)
  fecharMosaico(t.dataset.cam);
});

// ---- microfone -> alto-falante ------------------------------------------------
// AudioWorklet: media as amostras do microfone ate 8 kHz e manda blocos de 40 ms.
const DOWNSAMPLER = `
class Down8k extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 8000; this.acc = 0; this.sum = 0; this.n = 0; this.out = new Int16Array(320); this.len = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]; this.n++; this.acc++;
      if (this.acc >= this.ratio) {
        this.acc -= this.ratio;
        const v = Math.max(-1, Math.min(1, (this.sum / this.n) * 1.5));
        this.sum = 0; this.n = 0;
        this.out[this.len++] = v * 32767;
        if (this.len === 320) { this.port.postMessage(this.out.buffer.slice(0)); this.len = 0; }
      }
    }
    return true;
  }
}
registerProcessor('down-8k', Down8k);`;

class Talk {
  async start(camId, onState) {
    this.stop();
    this.onState = onState;
    onState('connecting');
    // o AudioContext precisa nascer dentro do toque (iOS)
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    try {
      this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (_) {
      this.stop();
      onState('error', 'Permita o uso do microfone para falar pela câmera.');
      return;
    }
    if (this.ctx !== ctx) { this.mic.getTracks().forEach(t => t.stop()); return; } // soltou antes da permissao
    await ctx.resume();
    const moduleUrl = URL.createObjectURL(new Blob([DOWNSAMPLER], { type: 'text/javascript' }));
    await ctx.audioWorklet.addModule(moduleUrl);
    URL.revokeObjectURL(moduleUrl);
    if (this.ctx !== ctx) return;
    const node = new AudioWorkletNode(ctx, 'down-8k');
    const silent = ctx.createGain();
    silent.gain.value = 0; // processa sem tocar o proprio microfone no aparelho
    ctx.createMediaStreamSource(this.mic).connect(node).connect(silent).connect(ctx.destination);

    const ws = this.ws = new WebSocket(`${WS_API}/api/cameras/${camId}/talk`);
    ws.binaryType = 'arraybuffer';
    node.port.onmessage = (e) => { if (this.ready && ws.readyState === WebSocket.OPEN) ws.send(e.data); };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === 'ready') { this.ready = true; onState('talking'); }
      else if (msg.type === 'error') { onState('error', msg.error); this.stop(); }
    };
    ws.onclose = () => { if (this.ws === ws) { this.stop(); onState('idle'); } };
  }

  stop() {
    this.ready = false;
    if (this.ws) { const ws = this.ws; this.ws = null; ws.close(); }
    if (this.mic) { this.mic.getTracks().forEach(t => t.stop()); this.mic = null; }
    if (this.ctx) { this.ctx.close().catch(() => {}); this.ctx = null; }
  }
}

// ---- estado da tela -----------------------------------------------------------
const state = { cameras: [], selected: null, quality: {}, controls: null, recCam: null,
  thumbTimer: null, stateTimer: null, tab: 'live', warnedOldServer: false };
const live = new LivePlayer($('#liveVideo'), stageMsg);
const talk = new Talk();

function showLogin() {
  live.close();
  talk.stop();
  clearInterval(state.thumbTimer);
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#password').focus();
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#loginError');
  err.textContent = '';
  try {
    await api('login', { method: 'POST', body: { password: $('#password').value } });
    $('#password').value = '';
    start();
  } catch (ex) {
    err.textContent = ex.status === 401 ? 'Senha incorreta.'
      : ex.status === 429 ? 'Muitas tentativas. Tente de novo em 15 minutos.' : ex.message;
  }
});

async function start() {
  let st;
  try { st = await api('state?view=1'); } catch (ex) { if (ex.status !== 401) { showLogin(); $('#loginError').textContent = ex.message; } return; }
  $('#login').hidden = true;
  $('#app').hidden = false;
  state.cameras = st.config.cameras;
  renderStatus(st);
  // dono ve a aba Ajustes (o gravador recusa a configuracao para os outros)
  $('#tabAjustes').hidden = st.papel !== 'dono';
  if (LOCAL) vinculoPendente();
  if (!state.cameras.length) {
    // instalacao nova: o dono vai direto cadastrar a primeira camera
    $('#camName').textContent = 'Nenhuma câmera';
    if (st.papel === 'dono') showTab('ajustes');
    else stageMsg('Nenhuma câmera cadastrada ainda.');
    return;
  }
  renderRecCams();
  renderRail();
  if (location.hash === '#gravacoes') showTab('rec');
  else if (location.hash === '#alertas') showTab('alerts');
  else if (location.hash.startsWith('#ajustes') && st.papel === 'dono') showTab('ajustes');
  else if (location.hash === '#mosaico') { selectCamera(state.selected || state.cameras[0].id); abrirMosaico(); }
  else selectCamera(state.selected || state.cameras[0].id);
  prepararAvisos();
  atualizaAlertas(st);
  clearInterval(state.thumbTimer);
  state.thumbTimer = setInterval(refreshRail, 20000);
  clearInterval(state.stateTimer);
  state.stateTimer = setInterval(pollStatus, 30000);
}

function pollStatus() {
  if (document.hidden) return; // com a aba escondida ninguem le o aviso
  api('state?view=1').then(renderStatus).catch(() => {});
}

function renderStatus(st) {
  // entrou ou saiu de privacidade desde a ultima olhada: a camera na tela muda junto
  const antes = (state.privacidade || []).join(',');
  state.privacidade = st.privacidade || [];
  if (antes !== state.privacidade.join(',') && state.tab === 'live' && state.selected && state.cameras.length) {
    selectCamera(state.selected);
    refreshRail(true);
  }
  if (st.saude) state.saude = st.saude;
  renderSaude(st);
  if (st.events) atualizaAlertas(st);
  renderDisco(st);
  const el = $('#recStatus');
  const recording = Object.values(st.cameras || {}).filter(c => c.recording).length;
  el.classList.toggle('on', st.recording && recording > 0);
  const texto = st.recording
    ? (recording === 1 ? 'Gravando 1 câmera' : `Gravando ${recording} câmeras`)
    : 'Gravação parada';
  // o texto vive num <span> porque no celular, com tres abas, so o ponto cabe
  $('#recStatusText').textContent = texto;
  el.title = texto;
}

// ---- abas -------------------------------------------------------------------
const HASH_ABA = { rec: '#gravacoes', alerts: '#alertas', ajustes: '#ajustes' };
let ajustes = null;   // modulo da aba Ajustes, carregado so quando o dono abre
function showTab(which) {
  const antes = state.tab;
  if (mosaico.on) fecharMosaico(null, false);
  state.tab = which;
  for (const [aba, botao] of [['live', '#tabLive'], ['rec', '#tabRec'], ['alerts', '#tabAlerts'], ['ajustes', '#tabAjustes']]) {
    $(botao).setAttribute('aria-selected', String(which === aba));
  }
  $('#viewLive').hidden = which !== 'live';
  $('#viewRec').hidden = which !== 'rec';
  $('#viewAlerts').hidden = which !== 'alerts';
  $('#viewAjustes').hidden = which !== 'ajustes';
  if (antes === 'ajustes' && which !== 'ajustes') {
    if (ajustes) ajustes.fechar();
    // camera nova, renomeada ou excluida em Ajustes: o resto do painel acompanha
    recarregarCameras().then(() => { if (state.tab === 'live' && state.selected) selectCamera(state.selected); });
  }
  $('#liveVideo').hidden = which !== 'live';
  $('#recVideo').hidden = which !== 'rec';
  history.replaceState(null, '', HASH_ABA[which] || location.pathname + location.search);
  if (which === 'live') {
    closePlayer();
    stageMsg('');
    selectCamera(state.selected);
    idlePoke();
    return;
  }
  // fora do ao vivo nada de video nem microfone abertos: gastariam dados do
  // celular sem ninguem olhando
  live.close();
  talk.stop();
  stageMsg('');
  hud.classList.remove('idle');
  if (which === 'rec') openRecordings();
  else if (which === 'ajustes') { closePlayer(); abrirAjustes(); }
  else { closePlayer(); abrirAlertas(); }
}
async function recarregarCameras() {
  let st;
  try { st = await api('state?view=1'); } catch (_) { return; }
  const antes = JSON.stringify(state.cameras.map(c => [c.id, c.name, c.liveStream]));
  state.cameras = st.config.cameras;
  renderStatus(st);
  if (JSON.stringify(state.cameras.map(c => [c.id, c.name, c.liveStream])) === antes) return;
  if (!state.cameras.some(c => c.id === state.selected)) state.selected = state.cameras[0] ? state.cameras[0].id : null;
  if (!state.cameras.some(c => c.id === state.recCam)) state.recCam = null;
  if (state.cameras.length) { renderRecCams(); renderRail(); stageMsg(''); }
  if (!state.stateTimer) state.stateTimer = setInterval(pollStatus, 30000);
  if (!state.thumbTimer) state.thumbTimer = setInterval(refreshRail, 20000);
}
async function abrirAjustes() {
  try {
    if (!ajustes) ajustes = await import('/ajustes.js');
    await ajustes.abrir({ api, mediaUrl, toast, LOCAL });
  } catch (ex) { toast(`Não consegui abrir os ajustes: ${ex.message}`); }
}
$('#tabAjustes').addEventListener('click', () => showTab('ajustes'));
$('#tabLive').addEventListener('click', () => showTab('live'));
$('#tabRec').addEventListener('click', () => showTab('rec'));
$('#tabAlerts').addEventListener('click', () => showTab('alerts'));

// ---- esconder o HUD quando ninguem mexe (ao vivo) -----------------------------
const hud = $('#hud');
let idleTimer = null;
function idleLocked() {
  return state.tab !== 'live' || !$('#ptzPanel').hidden || !$('#setPanel').hidden || !!talk.ctx;
}
function idlePoke() {
  // a classe sai antes do refresh: refreshRail desiste se o HUD ainda estiver escondido
  const voltou = hud.classList.contains('idle');
  hud.classList.remove('idle');
  if (voltou) refreshRail(true); // estavam paradas: atualiza agora
  clearTimeout(idleTimer);
  if (idleLocked()) return;
  idleTimer = setTimeout(() => { if (!idleLocked()) hud.classList.add('idle'); }, 6000);
}
for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel']) {
  window.addEventListener(ev, idlePoke, { passive: true });
}

// ---- palco: toque e tela cheia ------------------------------------------------
// O toque alterna os controles. O estado vale o de ANTES do dedo encostar: o
// pointerdown da janela (idlePoke) ja os mostra, e o click que vem depois via
// "visiveis" e os escondia de novo -- no celular eles piscavam e sumiam.
// (o pointerdown do palco dispara antes do da janela: o evento sobe do alvo)
let hudEstavaOculto = false;
$('#stage').addEventListener('pointerdown', () => { hudEstavaOculto = hud.classList.contains('idle'); });
$('#stage').addEventListener('click', () => {
  if (state.tab === 'rec') { togglePlay(); return; }
  if (hudEstavaOculto) idlePoke();
  else { clearTimeout(idleTimer); hud.classList.add('idle'); }
});
// segurar o dedo no video abria o menu do navegador (salvar video, etc.)
$('#stage').addEventListener('contextmenu', (e) => e.preventDefault());
$('#stage').addEventListener('dblclick', () => {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.documentElement.requestFullscreen?.().catch(() => {});
});
$('#btnFit').addEventListener('click', () => {
  const fill = $('#app').dataset.fit !== 'fill';
  $('#app').dataset.fit = fill ? 'fill' : 'fit';
  $('#btnFit').setAttribute('aria-pressed', String(fill));
  $('#btnFit').setAttribute('aria-label', fill ? 'Ajustar à tela' : 'Preencher a tela');
});

// ---- camera selecionada -------------------------------------------------------
function camById(id) { return state.cameras.find(c => c.id === id); }

const emPrivacidade = (id) => (state.privacidade || []).includes(id);
function selectCamera(id) {
  const cam = camById(id);
  if (!cam) return;
  state.selected = id;
  $('#camName').textContent = cam.name;
  for (const b of $('#camRail').children) b.setAttribute('aria-current', String(b.dataset.cam === id));
  if (emPrivacidade(id)) {
    // desligada de proposito: nada de tentar conectar e mostrar "sem conexao"
    live.close();
    stageMsg(`🔒 ${cam.name} em privacidade: tem morador em casa. Volta sozinha quando a casa esvaziar.`);
    return;
  }
  stageMsg('');
  if (state.quality[id] == null) state.quality[id] = cam.liveStream === 0 ? 0 : 1;
  updateQualityButton();
  setSound(false);
  live.open(id, state.quality[id]);
  for (const b of $('#camRail').children) b.setAttribute('aria-current', String(b.dataset.cam === id));
  loadControls(id);
}

function renderRail() {
  const box = $('#camRail');
  box.replaceChildren(...state.cameras.map(cam => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'rail-cam';
    b.dataset.cam = cam.id;
    b.setAttribute('aria-current', String(cam.id === state.selected));
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    b.append(img, Object.assign(document.createElement('span'), { textContent: cam.name }));
    b.addEventListener('click', () => { if (cam.id !== state.selected) selectCamera(cam.id); });
    return b;
  }));
  refreshRail(true);
}

async function refreshRail(all = false) {
  // Cada foto acorda o RTSP da camera no PC e gasta dados do celular: so renova
  // se alguem estiver de fato olhando o trilho.
  if (state.tab !== 'live' || document.hidden || hud.classList.contains('idle')) return;
  for (const b of $('#camRail').children) {
    if (!all && b.dataset.cam === state.selected) continue; // a selecionada ja esta ao vivo
    b.classList.toggle('privada', emPrivacidade(b.dataset.cam));
    if (emPrivacidade(b.dataset.cam)) { b.querySelector('img').removeAttribute('src'); continue; }
    try { b.querySelector('img').src = `${await mediaUrl(`cameras/${b.dataset.cam}/snapshot?stream=1`)}&_=${Date.now()}`; } catch (_) {}
  }
}

function updateQualityButton() {
  const hd = state.quality[state.selected] === 0;
  $('#btnQuality').textContent = hd ? 'HD' : 'SD';
  $('#btnQuality').setAttribute('aria-pressed', String(hd));
  $('#btnQuality').setAttribute('aria-label', hd ? 'Qualidade alta; tocar para economizar dados' : 'Qualidade econômica; tocar para alta');
}
$('#btnQuality').addEventListener('click', () => {
  state.quality[state.selected] = state.quality[state.selected] === 0 ? 1 : 0;
  updateQualityButton();
  live.open(state.selected, state.quality[state.selected]);
});

function setSound(on) {
  const v = $('#liveVideo');
  v.muted = !on;
  $('#btnSound').setAttribute('aria-pressed', String(on));
  $('#btnSound').setAttribute('aria-label', on ? 'Desligar som' : 'Ligar som');
  if (on) v.play().catch(() => {});
}
$('#btnSound').addEventListener('click', () => setSound($('#liveVideo').muted));

$('#btnPhoto').addEventListener('click', async () => {
  const cam = camById(state.selected);
  try {
    const res = await fetch(`${API}/api/cameras/${cam.id}/snapshot?stream=0`, { credentials: 'include' });
    if (!res.ok) throw new Error();
    const blob = await res.blob();
    const a = document.createElement('a');
    const stamp = new Date().toLocaleString('sv-SE').replace(/[: ]/g, '-');
    a.href = URL.createObjectURL(blob);
    a.download = `${cam.name}-${stamp}.jpg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (_) {
    toast('Não foi possível salvar a foto. Tente de novo.');
  }
});

// paineis flutuantes: um de cada vez
function togglePanel(btnSel, panelSel) {
  const panel = $(panelSel), btn = $(btnSel);
  const open = panel.hidden;
  for (const [b, p] of [['#btnPtz', '#ptzPanel'], ['#btnSet', '#setPanel']]) {
    $(p).hidden = true;
    $(b).setAttribute('aria-pressed', 'false');
  }
  panel.hidden = !open;
  btn.setAttribute('aria-pressed', String(open));
  idlePoke();
}
$('#btnPtz').addEventListener('click', () => togglePanel('#btnPtz', '#ptzPanel'));
$('#btnSet').addEventListener('click', () => togglePanel('#btnSet', '#setPanel'));

// ---- falar --------------------------------------------------------------------
const talkBtn = $('#btnTalk');
function talkState(s, message) {
  talkBtn.dataset.state = s;
  if (s === 'error') { toast(message); talkBtn.dataset.state = 'idle'; }
  $('#talkHint').textContent = s === 'talking' ? 'Falando… solte para parar.'
    : s === 'connecting' ? 'Conectando…' : (talkBtn.dataset.hint || '');
}
function talkDown(e) {
  if (talkBtn.disabled || talk.ctx) return;
  e.preventDefault();
  setSound(false); // evita o som da camera voltar pelo microfone
  talk.start(state.selected, talkState);
}
function talkUp() {
  if (!talk.ctx) return;
  talk.stop();
  talkState('idle');
}
talkBtn.addEventListener('pointerdown', (e) => { talkBtn.setPointerCapture(e.pointerId); talkDown(e); });
talkBtn.addEventListener('pointerup', talkUp);
talkBtn.addEventListener('pointercancel', talkUp);
talkBtn.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) talkDown(e); });
talkBtn.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') talkUp(); });
talkBtn.addEventListener('contextmenu', (e) => e.preventDefault());

// ---- controles ----------------------------------------------------------------
async function loadControls(id) {
  $('#noControls').hidden = true;
  talkBtn.disabled = true;
  talkBtn.dataset.hint = '';
  $('#talkHint').textContent = '';
  for (const b of ['#btnPtz', '#btnSet']) $(b).disabled = true;
  let info;
  try { info = await api(`cameras/${id}/controls`); } catch (ex) {
    // o servidor manda o motivo (câmera fora do ar, ONVIF desligado no app...)
    const motivo = ex.status && ex.status !== 401 ? ex.message.replace(/^onvif:\s*/, '') : 'a câmera não respondeu.';
    if (state.selected === id) {
      talkBtn.dataset.hint = `Controles indisponíveis agora: ${motivo}`;
      $('#talkHint').textContent = talkBtn.dataset.hint;
    }
    return;
  }
  if (state.selected !== id) return;
  state.controls = info;
  if (!info.supported) {
    $('#btnSet').disabled = false;
    $('#noControls').hidden = false;
    $('#lightBox').hidden = $('#volumeBox').hidden = true;
    talkBtn.dataset.hint = 'Esta câmera não tem alto-falante.';
    $('#talkHint').textContent = talkBtn.dataset.hint;
    return;
  }
  const ab = info.abilities;
  talkBtn.disabled = !ab.talk;
  talkBtn.dataset.hint = ab.talk ? 'Segure para falar pela câmera.' : 'Esta câmera não tem alto-falante.';
  $('#talkHint').textContent = talkBtn.dataset.hint;
  $('#btnPtz').disabled = !ab.ptz;
  $('#btnSet').disabled = !(ab.light || ab.volume);
  $('#lightBox').hidden = !ab.light;
  $('#volumeBox').hidden = !ab.volume;
  if (ab.light && info.light) renderLight(info.light);
  if (ab.volume) { $('#volume').value = info.volume; $('#volumeOut').textContent = info.volume; }
}

function renderLight(light) {
  for (const b of document.querySelectorAll('[data-light]')) b.setAttribute('aria-checked', String(b.dataset.light === light.WorkMode));
  $('#brightness').value = light.Brightness;
  $('#brightnessOut').textContent = light.Brightness;
}

async function control(path, body, doneMessage) {
  try {
    const r = await api(`cameras/${state.selected}/${path}`, { method: 'POST', body });
    if (doneMessage) toast(doneMessage);
    return r;
  } catch (ex) {
    if (ex.status !== 401) toast(ex.message);
    return null;
  }
}

for (const b of document.querySelectorAll('[data-ptz]')) {
  const cmd = b.dataset.ptz;
  const stop = () => { if (!b.classList.contains('moving')) return; b.classList.remove('moving'); control('ptz', { command: cmd, action: 'stop' }); };
  b.addEventListener('pointerdown', (e) => { b.setPointerCapture(e.pointerId); b.classList.add('moving'); control('ptz', { command: cmd, action: 'start' }); });
  b.addEventListener('pointerup', stop);
  b.addEventListener('pointercancel', stop);
  b.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); b.classList.add('moving'); control('ptz', { command: cmd, action: 'start' }); } });
  b.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') stop(); });
}

for (const b of document.querySelectorAll('[data-light]')) {
  b.addEventListener('click', async () => {
    const r = await control('light', { mode: b.dataset.light });
    if (r) renderLight(r.light);
  });
}
$('#brightness').addEventListener('input', () => { $('#brightnessOut').textContent = $('#brightness').value; });
$('#brightness').addEventListener('change', async () => {
  const r = await control('light', { brightness: Number($('#brightness').value) });
  if (r) renderLight(r.light);
});
$('#volume').addEventListener('input', () => { $('#volumeOut').textContent = $('#volume').value; });
$('#volume').addEventListener('change', () => control('volume', { volume: Number($('#volume').value) }, 'Volume ajustado'));
$('#btnReboot').addEventListener('click', async () => {
  const cam = camById(state.selected);
  if (!confirm(`Reiniciar ${cam.name}? A gravação dela para por cerca de um minuto.`)) return;
  if (await control('reboot', {}, `${cam.name} está reiniciando`)) live.open(cam.id, state.quality[cam.id]);
});

// ============================================================================
//  Gravacoes: linha do tempo com tira de quadros
// ============================================================================
const CELL_W = 112;                  // largura de um "quadro" na tira
const ZOOMS = [                      // quanto tempo cabe em cada quadro
  { step: 3600, label: '1 h' },
  { step: 1800, label: '30 min' },
  { step: 600, label: '10 min' },
  { step: 300, label: '5 min' },
  { step: 60, label: '1 min' },
  { step: 15, label: '15 s' }
];
const TICKS = [15, 30, 60, 300, 600, 1800, 3600, 7200, 21600, 43200, 86400];

const clock = ms => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const hhmm = ms => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
// nos zooms curtos, sem os segundos as etiquetas ficariam todas iguais
const stamp = (ms, stepSec) => (stepSec < 60 ? clock(ms) : hhmm(ms));
function midnight(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
// Alinha na grade contando a partir da meia-noite local: os quadros caem sempre
// em horas redondas (:00, :05...) e as miniaturas se reaproveitam entre zooms.
function gridFloor(ms, stepSec) {
  const base = midnight(ms), s = stepSec * 1000;
  return base + Math.floor((ms - base) / s) * s;
}
// Inicio pelo nome do arquivo (%Y-%m-%d_%H-%M-%S.mkv). A lista de arquivos nao
// depende do startMs do servidor: assim ela serve tambem quando o PC de casa
// ainda esta numa versao antiga, que e quando mais se precisa dela.
function startOfName(name) {
  const m = /(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)(?:-(\d\d))?/.exec(name || '');
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime() : null;
}
function dayLabel(ms) {
  const diff = Math.round((midnight(Date.now()) - midnight(ms)) / 86400000);
  if (diff === 0) return 'Hoje';
  if (diff === 1) return 'Ontem';
  return new Date(ms).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
}

// Fila das miniaturas: poucas de cada vez e sempre a mais perto do cursor primeiro
// (do lado do servidor cada uma e um ffmpeg).
const thumbQueue = {
  pending: new Map(), // cell -> { cam, file, sec }
  running: 0,
  max: 4,   // o servidor aceita 4 ao mesmo tempo
  push(cell, job) { this.pending.set(cell, job); this.pump(); },
  drop(cell) { this.pending.delete(cell); },
  pump() {
    while (this.running < this.max && this.pending.size) {
      let best = null, bestD = Infinity;
      for (const [cell, job] of this.pending) {
        const d = Math.abs(Number(cell.dataset.dist) || 0);
        if (d < bestD) { bestD = d; best = [cell, job]; }
      }
      const [cell, job] = best;
      this.pending.delete(cell);
      this.running++;
      this.load(cell, job).finally(() => { this.running--; this.pump(); });
    }
  },
  async load(cell, job, attempt = 0) {
    const img = cell.querySelector('img');
    if (!img || !cell.isConnected) return;
    try {
      const src = await mediaUrl(`recordings/${job.cam}/thumb/${encodeURIComponent(job.file)}/${job.sec}`);
      await new Promise((resolve, reject) => {
        img.onload = () => { img.classList.add('ready'); cell.dataset.src = src; resolve(); };
        img.onerror = reject;
        img.src = src;
      });
    } catch (_) {
      // 503 = fila cheia no PC; 404 = quadro que nao existe (arquivo curto)
      if (attempt < 1 && cell.isConnected) {
        await new Promise(r => setTimeout(r, 1500));
        return this.load(cell, job, attempt + 1);
      }
      cell.classList.add('gap');
    }
  }
};

class Timeline {
  constructor() {
    this.strip = $('#tlStrip');
    this.track = $('#tlTrack');
    this.ruler = $('#tlRuler');
    this.segs = [];
    this.cells = new Map();  // instante do quadro -> elemento
    this.center = Date.now();
    this.zoom = 3;
    this.dragging = false;
    this.loadTimer = null;
    this._bind();
  }

  get step() { return ZOOMS[this.zoom].step; }
  get pxPerSec() { return CELL_W / this.step; }

  setSegments(items) {
    this.segs = items
      .filter(it => it.startMs && it.durationMs > 1000)
      .map(it => ({ name: it.name, start: it.startMs, end: it.startMs + it.durationMs, growing: it.growing }))
      .sort((a, b) => a.start - b.start);
    this.min = this.segs.length ? this.segs[0].start : Date.now();
    this.max = this.segs.length ? this.segs[this.segs.length - 1].end : Date.now();
    $('#tlEmpty').hidden = !!this.segs.length;
    this.strip.hidden = !this.segs.length;
  }

  // Que gravacao cobre este instante (e a que segundo dela).
  at(ms) {
    for (const seg of this.segs) {
      if (ms >= seg.start && ms < seg.end) return { seg, sec: Math.floor((ms - seg.start) / 1000) };
    }
    return null;
  }

  clamp(ms) { return Math.min(this.max - 500, Math.max(this.min, ms)); }

  render() {
    const W = this.strip.clientWidth;
    if (!W || !this.segs.length) return;
    const pps = this.pxPerSec;
    const spanMs = (W / pps) * 1000;
    const left = this.center - spanMs / 2;
    const margin = spanMs / 2;
    const xOf = ms => (ms - left) / 1000 * pps;

    // quadros: um por passo da grade, na largura exata do passo
    const stepMs = this.step * 1000;
    const from = gridFloor(left - margin, this.step);
    const to = left + spanMs + margin;
    const want = new Set();
    for (let t = from; t < to; t += stepMs) {
      if (t + stepMs <= this.min || t >= this.max) continue; // fora do que existe gravado
      want.add(t);
      let cell = this.cells.get(t);
      if (!cell) { cell = this._cell(t, stepMs, this.step); this.cells.set(t, cell); this.track.append(cell); }
      cell.dataset.dist = String(Math.round((t + stepMs / 2 - this.center) / 1000));
      cell.style.left = `${xOf(t) + 1}px`;
      cell.style.width = `${Math.max(2, xOf(t + stepMs) - xOf(t) - 2)}px`;
    }
    for (const [t, cell] of this.cells) {
      if (want.has(t)) continue;
      thumbQueue.drop(cell);
      cell.remove();
      this.cells.delete(t);
    }
    thumbQueue.pump();

    // regua: marcas em tempos redondos, com pelo menos ~150px entre elas
    const tickSec = TICKS.find(s => s * pps >= 150) || TICKS[TICKS.length - 1];
    const ticks = [];
    let firstTick = gridFloor(left, tickSec);
    if (firstTick < left) firstTick += tickSec * 1000; // senao a etiqueta sai cortada
    for (let t = firstTick; t < left + spanMs; t += tickSec * 1000) {
      const el = document.createElement('span');
      el.className = 'tl-tick';
      el.style.left = `${xOf(t)}px`;
      el.textContent = tickSec >= 86400 ? dayLabel(t) : stamp(t, tickSec);
      ticks.push(el);
    }
    this.ruler.replaceChildren(...ticks);

    $('#tlClock').textContent = clock(this.center);
    $('#tlDay').textContent = dayLabel(this.center);
    $('#tlZoom').textContent = ZOOMS[this.zoom].label;
    this.strip.setAttribute('aria-valuemin', String(Math.round(this.min / 1000)));
    this.strip.setAttribute('aria-valuemax', String(Math.round(this.max / 1000)));
    this.strip.setAttribute('aria-valuenow', String(Math.round(this.center / 1000)));
    this.strip.setAttribute('aria-valuetext', `${dayLabel(this.center)}, ${clock(this.center)}`);
  }

  _cell(t, stepMs, stepSec) {
    const cell = document.createElement('div');
    cell.className = 'tl-cell';
    const hit = this.at(t + Math.min(stepMs, 4000) / 2);
    if (!hit) { cell.classList.add('gap'); return cell; }
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    cell.append(img, Object.assign(document.createElement('time'), { textContent: stamp(t, stepSec) }));
    thumbQueue.push(cell, { cam: state.recCam, file: hit.seg.name, sec: hit.sec });
    return cell;
  }

  // Quadro sob o cursor, para a previa em tela cheia enquanto arrasta.
  frameUnderHead() {
    const t = gridFloor(this.center, this.step);
    const cell = this.cells.get(t);
    return cell && cell.dataset.src;
  }

  goTo(ms, { load = true } = {}) {
    this.center = this.clamp(ms);
    this.render();
    if (load) this.scheduleLoad();
  }

  panPx(dx) { this.goTo(this.center - dx / this.pxPerSec * 1000, { load: false }); }

  clearCells() {
    for (const [, cell] of this.cells) { thumbQueue.drop(cell); cell.remove(); }
    this.cells.clear();
  }

  setZoom(i) {
    const next = Math.min(ZOOMS.length - 1, Math.max(0, i));
    if (next === this.zoom) return;
    this.zoom = next;
    this.clearCells();
    this.render();
  }

  cancelLoad() { clearTimeout(this.loadTimer); }

  scheduleLoad() {
    clearTimeout(this.loadTimer);
    // cada ponto novo abre uma conversao no PC: espera a mao parar
    this.loadTimer = setTimeout(() => playAt(this.center), 400);
  }

  _bind() {
    const strip = this.strip;
    const points = new Map();
    let lastX = 0, pinch = 0, moved = 0, vel = 0, lastT = 0, inertia = null;

    const stopInertia = () => { cancelAnimationFrame(inertia); inertia = null; };

    strip.addEventListener('pointerdown', (e) => {
      if (!this.segs.length) return;
      strip.setPointerCapture(e.pointerId);
      points.set(e.pointerId, e.clientX);
      stopInertia();
      if (points.size === 1) {
        this.dragging = true;
        strip.classList.add('dragging');
        lastX = e.clientX; moved = 0; vel = 0; lastT = e.timeStamp;
        follow.off();
      } else if (points.size === 2) {
        const [a, b] = [...points.values()];
        pinch = Math.abs(a - b);
      }
    });

    strip.addEventListener('pointermove', (e) => {
      if (!points.has(e.pointerId)) return;
      points.set(e.pointerId, e.clientX);
      if (points.size >= 2) {
        const [a, b] = [...points.values()];
        const d = Math.abs(a - b);
        if (pinch && Math.abs(d - pinch) > 60) { this.setZoom(this.zoom + (d > pinch ? 1 : -1)); pinch = d; }
        return;
      }
      const dx = e.clientX - lastX;
      lastX = e.clientX;
      moved += Math.abs(dx);
      const dt = e.timeStamp - lastT || 16;
      vel = dx / dt; lastT = e.timeStamp;
      this.panPx(dx);
      showScrub(this.frameUnderHead());
    });

    const up = (e) => {
      if (!points.delete(e.pointerId)) return;
      if (points.size) return;
      this.dragging = false;
      strip.classList.remove('dragging');
      if (moved < 4) { // toque seco: vai para o ponto tocado
        const r = strip.getBoundingClientRect();
        this.goTo(this.center + (e.clientX - (r.left + r.width / 2)) / this.pxPerSec * 1000);
        return;
      }
      // pequena inercia, como numa mesa de corte
      const startVel = vel;
      const t0 = performance.now();
      const glide = (now) => {
        const k = Math.exp(-(now - t0) / 140);
        const dx = startVel * 16 * k;
        if (Math.abs(dx) < 0.4) { inertia = null; return this.scheduleLoad(); }
        this.panPx(dx);
        inertia = requestAnimationFrame(glide);
      };
      if (Math.abs(startVel) > 0.15) inertia = requestAnimationFrame(glide);
      else this.scheduleLoad();
    };
    strip.addEventListener('pointerup', up);
    strip.addEventListener('pointercancel', up);

    strip.addEventListener('wheel', (e) => {
      if (!this.segs.length) return;
      e.preventDefault();
      stopInertia();
      follow.off();
      if (e.ctrlKey) { this.setZoom(this.zoom + (e.deltaY < 0 ? 1 : -1)); this.scheduleLoad(); return; }
      this.panPx(-(Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY));
      this.scheduleLoad();
    }, { passive: false });

    strip.addEventListener('keydown', (e) => {
      const big = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowLeft') { follow.off(); this.goTo(this.center - this.step * 1000 * big); }
      else if (e.key === 'ArrowRight') { follow.off(); this.goTo(this.center + this.step * 1000 * big); }
      else if (e.key === '+' || e.key === '=') this.setZoom(this.zoom + 1);
      else if (e.key === '-') this.setZoom(this.zoom - 1);
      else return;
      e.preventDefault();
    });

    addEventListener('resize', () => this.render());
  }
}

const tl = new Timeline();

// A previa e o proprio quadro da tira: aparece durante o arrasto e sai quando o
// video volta a tocar naquele ponto.
function showScrub(src) {
  const el = $('#scrubFrame');
  if (!src) return;
  if (el.getAttribute('src') !== src) el.src = src;
  el.hidden = false;
}
function hideScrub() { clearTimeout(scrubTimer); $('#scrubFrame').hidden = true; }
let scrubTimer = null;
// se o video nao comecar, a previa sai sozinha (senao ficaria congelada na tela)
function scrubFallback() { clearTimeout(scrubTimer); scrubTimer = setTimeout(hideScrub, 12000); }

// Acompanha o video: o cursor anda junto com o que esta tocando.
const follow = {
  on: true,
  off() { this.on = false; },
  tick() {
    if (!this.on || tl.dragging || player.startSec == null || !player.seg) return;
    const v = $('#recVideo');
    if (v.paused) return;
    tl.center = tl.clamp(player.seg.start + (player.startSec + v.currentTime) * 1000);
    tl.render();
  }
};

const player = { seg: null, startSec: null, hls: null };
let Hls = null;

async function openRecordings() {
  // vindo de um alerta: vai ao instante dele em vez do fim da gravacao
  const alvo = state.irPara;
  state.irPara = null;
  await loadRecordings();
  if (!tl.segs.length) return;
  follow.on = true;
  tl.goTo(alvo != null ? alvo : tl.max - 30000);
}

function renderRecCams() {
  if (!state.recCam) state.recCam = state.cameras[0].id;
  $('#recCams').replaceChildren(...state.cameras.map(cam => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(cam.id === state.recCam));
    b.textContent = cam.name;
    b.addEventListener('click', () => {
      if (cam.id === state.recCam) return;
      state.recCam = cam.id;
      renderRecCams();
      tl.cancelLoad();
      closePlayer();
      tl.clearCells(); // os quadros sao de outra camera
      openRecordings();
    });
    return b;
  }));
}

async function loadRecordings() {
  let items;
  try { items = (await api(`recordings/${state.recCam}`)).items; } catch (ex) {
    if (ex.status !== 401) { $('#tlEmpty').hidden = false; $('#tlEmpty').textContent = ex.message; tl.strip.hidden = true; }
    return;
  }
  // O painel (Vercel) e o servidor de casa sobem separados: se vierem gravacoes
  // sem startMs, quem esta velho e o servidor - e o aviso tem de dizer isso, em
  // vez de "nao ha gravacoes" com a lista cheia de arquivos ao lado.
  $('#tlEmpty').textContent = items.length
    ? 'O servidor de casa está numa versão antiga: reinicie o NVR para ver a linha do tempo. Os arquivos continuam na lista.'
    : 'Ainda não há gravações desta câmera.';
  tl.setSegments(items);
  renderFiles(items);
  if (items.length && !tl.segs.length && !state.warnedOldServer) { state.warnedOldServer = true; setFiles(true); }
}

function renderFiles(items) {
  const list = $('#recList');
  if (!items.length) {
    list.replaceChildren(Object.assign(document.createElement('p'), { className: 'rec-empty', textContent: 'Ainda não há gravações desta câmera.' }));
    return;
  }
  const nodes = [];
  let lastDay = '';
  for (const it of items) {
    const start = it.startMs || startOfName(it.name);
    if (!start) continue;
    const day = dayLabel(start);
    if (day !== lastDay) { nodes.push(Object.assign(document.createElement('h3'), { className: 'rec-day', textContent: day })); lastDay = day; }
    const row = document.createElement('div');
    row.className = 'rec-row';
    const time = Object.assign(document.createElement('button'), {
      type: 'button', className: 'rec-time', textContent: hhmm(start), title: 'Ir para este ponto'
    });
    time.addEventListener('click', () => { follow.on = true; tl.goTo(start + 1000); });
    const meta = Object.assign(document.createElement('span'), { className: 'rec-meta', textContent: `${Math.round(it.bytes / 1e6)} MB` });
    const growing = it.growing != null ? it.growing : Date.now() - it.mtime < 3 * 60e3;
    if (growing) meta.append(' ', Object.assign(document.createElement('span'), { className: 'now', textContent: 'gravando agora' }));
    const down = document.createElement('button');
    down.type = 'button';
    down.className = 'ico';
    down.setAttribute('aria-label', `Baixar gravação de ${hhmm(start)}`);
    down.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v10m0 0l-3.5-3.5M12 14l3.5-3.5M5 19h14"/></svg>';
    down.addEventListener('click', async () => { location.href = await mediaUrl(`recordings/${state.recCam}/download?file=${encodeURIComponent(it.name)}`); });
    row.append(time, meta, down);
    nodes.push(row);
  }
  list.replaceChildren(...nodes);
}

function setFiles(open) {
  $('#filesPanel').hidden = !open;
  $('#btnFiles').setAttribute('aria-pressed', String(open));
}
$('#btnFiles').addEventListener('click', () => setFiles($('#filesPanel').hidden));
$('#btnFilesClose').addEventListener('click', () => setFiles(false));

// Toca a partir de um instante do dia: reaproveita a conversao aberta quando o
// ponto ja esta no video carregado, senao abre outra no PC.
async function playAt(ms) {
  const hit = tl.at(ms);
  const video = $('#recVideo');
  if (!hit) { hideScrub(); stageMsg('Nada gravado neste horário.'); return; }
  stageMsg('');
  follow.on = true; // dai em diante o cursor anda junto com o video
  scrubFallback();
  if (player.seg && player.seg.name === hit.seg.name && player.startSec != null) {
    const t = hit.sec - player.startSec;
    const end = video.seekable.length ? video.seekable.end(video.seekable.length - 1) : 0;
    if (t >= 0 && t <= end) {
      video.currentTime = t;
      video.play().catch(() => {});
      return;
    }
  }
  player.seg = hit.seg;
  player.startSec = hit.sec;
  const src = await mediaUrl(`recordings/${state.recCam}/play/${encodeURIComponent(hit.seg.name)}/${hit.sec}/index.m3u8`);
  if (player.hls) { player.hls.destroy(); player.hls = null; }
  // hls.js sempre que houver MSE; HLS nativo so onde nao ha (iPhone). O Chrome
  // 153 passou a responder "maybe" para HLS nativo, mas nao toca o MPEG-TS que
  // o PC gera: com a ordem antiga toda gravacao morria com erro 4 e ficava em
  // "Preparando o video..." para sempre.
  const MS = window.ManagedMediaSource || window.MediaSource;
  if (MS) {
    // do proprio site (e nao de CDN): em casa, sem internet, a gravacao ainda toca
    if (!Hls) Hls = (await import('/vendor/hls.mjs')).default;
  }
  if (MS && Hls.isSupported()) {
    player.hls = new Hls({ maxBufferLength: 20 });
    player.hls.on(Hls.Events.ERROR, (_, d) => {
      if (d.fatal) stageMsg(`Não consegui tocar esta gravação (${d.details}). Toque em outro ponto da linha do tempo.`);
    });
    player.hls.loadSource(src);
    player.hls.attachMedia(video);
  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = src;
  } else {
    stageMsg('Este navegador não consegue tocar as gravações.');
    return;
  }
  video.play().catch(() => {});
}

function togglePlay() {
  const v = $('#recVideo');
  if (!player.seg) { tl.scheduleLoad(); return; }
  if (v.paused) { follow.on = true; v.play().catch(() => {}); } else v.pause();
  $('#btnPlay').dataset.playing = String(!v.paused);
}
$('#btnPlay').addEventListener('click', togglePlay);

// Velocidade da gravacao: 1x -> 2x -> 4x -> 8x -> 1x. O PC converte a ~10x o
// tempo real (playback.js), entao 8x ainda anda sem engasgar. Fica lembrada
// neste aparelho: quem revisa a noite inteira quer sempre rapido.
const VELOCIDADES = [1, 2, 4, 8];
let velocidade = 1;
try { velocidade = VELOCIDADES.includes(Number(localStorage.getItem('nvr.vel'))) ? Number(localStorage.getItem('nvr.vel')) : 1; } catch (_) {}
function aplicarVelocidade() {
  const v = $('#recVideo');
  // defaultPlaybackRate sobrevive a troca de src (outro arquivo, outro ponto)
  v.defaultPlaybackRate = velocidade;
  v.playbackRate = velocidade;
  const b = $('#btnVel');
  b.textContent = `${velocidade}×`;
  b.dataset.vel = String(velocidade);
  b.setAttribute('aria-label', `Velocidade ${velocidade}×, toque para mudar`);
}
$('#btnVel').addEventListener('click', () => {
  velocidade = VELOCIDADES[(VELOCIDADES.indexOf(velocidade) + 1) % VELOCIDADES.length];
  try { localStorage.setItem('nvr.vel', String(velocidade)); } catch (_) {}
  aplicarVelocidade();
});
$('#recVideo').addEventListener('loadedmetadata', aplicarVelocidade);
aplicarVelocidade();

const recVideo = $('#recVideo');
recVideo.addEventListener('playing', () => { hideScrub(); $('#btnPlay').dataset.playing = 'true'; stageMsg(''); });
recVideo.addEventListener('pause', () => { $('#btnPlay').dataset.playing = 'false'; });
recVideo.addEventListener('waiting', () => { if (state.tab === 'rec') stageMsg('Preparando o vídeo…'); });
// o player desistiu: diz, em vez de deixar "Preparando o video..." para sempre
recVideo.addEventListener('error', () => {
  if (state.tab === 'rec' && recVideo.getAttribute('src')) stageMsg('Não consegui tocar esta gravação. Toque em outro ponto da linha do tempo.');
});
recVideo.addEventListener('timeupdate', () => follow.tick());
recVideo.addEventListener('ended', () => {
  // acabou o arquivo: segue no seguinte, se houver
  const next = tl.segs.find(s => player.seg && s.start >= player.seg.end);
  if (next) { follow.on = true; tl.goTo(next.start + 1000); }
});

function closePlayer() {
  const video = $('#recVideo');
  if (player.hls) { player.hls.destroy(); player.hls = null; }
  video.removeAttribute('src');
  video.load();
  player.seg = null;
  player.startSec = null;
  hideScrub();
  $('#btnPlay').dataset.playing = 'false';
}

$('#btnNow').addEventListener('click', async () => { await loadRecordings(); follow.on = true; tl.goTo(tl.max - 30000); });
$('#btnDayPrev').addEventListener('click', () => { follow.off(); tl.goTo(tl.center - 86400000); });
$('#btnDayNext').addEventListener('click', () => { follow.off(); tl.goTo(tl.center + 86400000); });
$('#btnZoomIn').addEventListener('click', () => tl.setZoom(tl.zoom + 1));
$('#btnZoomOut').addEventListener('click', () => tl.setZoom(tl.zoom - 1));

// a gravacao em curso cresce: atualiza a lista de vez em quando
setInterval(() => { if (state.tab === 'rec' && !document.hidden && !tl.dragging) loadRecordings(); }, 60000);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { talk.stop(); talkState('idle'); return; }
  pollStatus();
  if (state.tab === 'live') refreshRail(true);
});

resolverCasa().then(async (ok) => {
  if (!ok) return;
  if (LOCAL) {
    // "Casas" leva ao hub (convites, quem tem acesso); sem vinculo nao ha casas
    const nome = HUB_LOCAL && HUB_LOCAL.casaNome;
    if (HUB_LOCAL) {
      $('#btnCasas').href = `${HUB_LOCAL.url}/casas`;
      $('#btnCasasNome').textContent = nome || 'Casas';
      $('#btnCasas').hidden = false;
      $('#linkCasas').href = `${HUB_LOCAL.url}/casas`;
    } else $('#linkCasas').hidden = true;
    $('#casaAtual').textContent = nome ? ` · ${nome}` : '';
    if (nome) document.title = `${nome} · Câmeras de casa`;
  }
  if (CASA) {
    $('#casaAtual').textContent = ` · ${CASA.nome}`;
    $('#btnCasasNome').textContent = CASA.nome;
    $('#btnCasas').hidden = false;
    document.title = `${CASA.nome} · Câmeras de casa`;
    // convidado so ve o ao vivo: as abas de gravacoes e alertas nem aparecem
    // (o gravador tambem recusa -- esconder aqui e so para nao oferecer)
    if (CASA.papel === 'convidado') { $('#tabRec').hidden = true; $('#tabAlerts').hidden = true; }
    if (!await entrarNoGravador()) {
      $('#loginError').textContent = CASA.papel === 'dono'
        ? 'Este gravador ainda não aceita o login do Google. Em Minhas casas, use "Vincular o gravador a esta casa" (uma vez só).'
        : 'O gravador desta casa ainda não aceita o login do Google. Peça a quem é dono para vinculá-lo.';
    }
  }
  start();
});

// ---- alertas ----------------------------------------------------------------
// A aba vive de dois pedaços: quem está em casa (vem da varredura de Wi-Fi do
// servidor) e o que as câmeras viram. Chega junto com o /api/state, que o painel
// já busca de 30 em 30 s; abrir a aba força uma busca na hora.
//
// A lista tem dois modos, e é o que separa "me avisa" de "deixa eu conferir":
//
//   Alertas  só o que passou na triagem do gravador — é esta lista que tem o
//            número vermelho e que corresponde ao que tocou o celular.
//   Tudo     a auditoria: cada quadro que virou registro, inclusive o que ficou
//            de fora, com o motivo ("confiança de 56%", "longe demais"). Nada é
//            apagado pela triagem; ela só decide o que sobe para a primeira
//            lista. Daqui se descobre qual número mexer em Ajustes → Detecção.
const ICONE_ALERTA = { person: '🧍', vehicle: '🚗', animal: '🐾', arrival: '🏠', departure: '🚪', tamper: '⚠️', motion: '👀', note: '🔔',
  offline: '📵', online: '✅', disco: '💾', resumo: '📋', portao: '🔓' };
const quando = (ms) => {
  const s = Math.floor((Date.now() - ms) / 1000);
  if (s < 60) return 'agora';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} d`;
};
const escapa = (t) => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function atualizaAlertas(st) {
  if (st.presence) renderCasa(st.presence);
  renderTriagem(st.triagem);
  // a lista so importa com a aba aberta; ai vem a completa (a do /api/state e curta)
  if (st.events && state.tab === 'alerts') abrirAlertas();
  const n = st.eventsUnseen || 0;
  const badge = $('#alertBadge');
  badge.hidden = !n;
  badge.textContent = n > 99 ? '99+' : String(n);
}

// Quanto a triagem cortou nas ultimas 24 h, no proprio botao da auditoria: sem
// esse numero ninguem descobre que a aba "Tudo" tem alguma coisa para contar.
function renderTriagem(t) {
  const b = $('#feedFiltrados');
  if (!b) return;
  const n = (t && t.filtrados) || 0;
  b.hidden = !n;
  b.textContent = n > 99 ? '99+' : String(n);
  b.title = n ? `${n} registro(s) filtrado(s) nas últimas 24 h` : '';
}

// "guardando 7 dias · 51 GB livres", e em ambar quando estiver perto do minimo.
// Abaixo de minFreeGB a retencao passa a apagar as gravacoes mais antigas antes
// do prazo: o historico encolhe sem ninguem perceber.
const GB = (b) => `${(b / 1e9).toFixed(b < 1e10 ? 1 : 0)} GB`;
function renderDisco(st) {
  const el = $('#disco');
  if (!el) return;
  const d = st.disk, c = st.config || {};
  if (!d || !d.total) { el.textContent = ''; return; }
  const minimo = (c.minFreeGB || 0) * 1e9;
  const apertado = minimo > 0 && d.free < minimo * 1.5;
  el.classList.toggle('apertado', apertado);
  // so fala quando ha problema: numero de disco e manutencao (vive em Ajustes)
  el.hidden = !apertado;
  el.textContent = apertado
    ? `${GB(d.free)} livres — perto do mínimo de ${c.minFreeGB} GB: as gravações mais antigas começam a ser apagadas antes dos ${c.retentionDays} dias.`
    : '';
}

// Saude das cameras num relance: gravando, sem sinal (desde quando) ou em
// privacidade. Convidado nao recebe `saude` e o cartao fica escondido.
function renderSaude(st) {
  const box = $('#saudeBox');
  if (!st.saude || !state.cameras.length) { box.hidden = true; return; }
  box.hidden = false;
  const priv = new Set(st.privacidade || []);
  const hora = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  let fora = 0;
  $('#saudeCams').innerHTML = state.cameras.map(cam => {
    const s = (st.saude.cameras || {})[cam.id] || {};
    const gravando = !!(st.cameras || {})[cam.id];
    let classe = st.recording === false ? 'privada' : '', nota = st.recording === false ? 'gravação parada' : gravando ? 'gravando' : 'conectando';
    if (priv.has(cam.id)) { classe = 'privada'; nota = 'privacidade'; }
    else if (s.semSinalDesde) { classe = 'fora'; nota = `sem sinal desde ${hora(s.semSinalDesde)}`; fora++; }
    return `<span class="saude-cam ${classe}">${escapa(cam.name)} <small>${escapa(nota)}</small></span>`;
  }).join('');
  const modelo = st.detect && st.detect.modelo;
  const partes = [];
  if (modelo && modelo.ok === false) partes.push('Detecção de pessoas desligada: ' + (modelo.motivo || 'sem o modelo'));
  $('#saudeResumo').textContent = partes.join(' · ');
  $('#saudeResumo').hidden = !partes.length;
  // sem sinal e o que importa: o cartao sobe para o topo quando alguma caiu
  box.classList.toggle('alarme', fora > 0);
}

function renderCasa(pr) {
  const alvo = $('#casaPessoas');
  if (!pr.pessoas || !pr.pessoas.length) {
    alvo.innerHTML = '<p class="casa-vazio">Ninguém cadastrado ainda. Cadastre os moradores no painel de casa.</p>';
    return;
  }
  const ordenados = pr.pessoas.slice().sort((a, b) => (b.emCasa - a.emCasa) || a.name.localeCompare(b.name));
  alvo.innerHTML = ordenados.map(p =>
    `<span class="morador ${p.emCasa ? 'dentro' : 'fora'}">${escapa(p.name)}</span>`).join('');
}

let feedAtual = [];
let feedModo = 'alertas';   // 'alertas' (passou na triagem) ou 'tudo' (auditoria)
const barrado = (e) => !!(e.triagem && e.triagem.passa === false);
// Num cartao de sessao o motivo de cada um traz um numero diferente ("56%",
// "73%"): ali vale a regra, e o numero de cada um aparece ao abrir a lista.
const REGRA_FORA = { confianca: 'confiança baixa', longe: 'longe demais',
  passagem: 'passou reto', enxurrada: 'muitos alertas seguidos', regra: 'regra da casa' };
// so estes tipos tem imagem para ver: "camera sem sinal" nao tem o que tocar
const COM_VIDEO = new Set(['person', 'vehicle', 'animal', 'motion', 'tamper', 'portao']);
// Sessoes: alertas seguidos da mesma camera e zona (menos de 15 min entre um e
// outro) viram um cartao so -- "Pessoa · Cozinha · 9×, das 21:03 as 21:30" no
// lugar de nove linhas iguais. Tocar no cartao abre a lista dele.
const SESSAO_MS = 15 * 60e3;
const AGRUPA = new Set(['person', 'vehicle', 'animal', 'motion']);
const CONFIANCA_BAIXA = 0.6;
const abertas = new Set();   // sessoes expandidas (pela chave do alerta mais novo)
// A regra entra na chave: na auditoria, oito cortes por "confiança baixa" viram
// um cartão só, e o alerta que passou no meio deles não se mistura com eles.
function sessoes(eventos) {
  const grupos = [];
  for (const e of eventos.slice().sort((a, b) => b.t - a.t)) {
    const chave = `${e.type}|${e.camId || ''}|${e.zone || ''}|${barrado(e) ? e.triagem.regra || 'fora' : ''}`;
    const g = grupos[grupos.length - 1];
    if (g && AGRUPA.has(e.type) && g.chave === chave && g.inicio - (e.endT || e.t) < SESSAO_MS) {
      g.itens.push(e); g.inicio = e.t;
    } else grupos.push({ chave, itens: [e], inicio: e.t });
  }
  return grupos;
}
const horaMin = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
function rotuloDia(ms) {
  const d = new Date(ms), hoje = new Date();
  const ontem = new Date(); ontem.setDate(hoje.getDate() - 1);
  if (d.toDateString() === hoje.toDateString()) return 'Hoje';
  if (d.toDateString() === ontem.toDateString()) return 'Ontem';
  return d.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
}
const quandoCurto = (ms) => Date.now() - ms < 3600e3 ? quando(ms) : horaMin(ms);

function cartaoAlerta(e, extra = {}) {
  const cam = state.cameras.find(c => c.id === e.camId);
  const incerto = e.score && e.score < CONFIANCA_BAIXA;
  // por que este não virou alerta: é a única coisa que a auditoria tem a mais.
  // Num cartão de sessão vale a regra; o número de cada um aparece ao abrir.
  const fora = !barrado(e) ? null
    : extra.sessao ? (REGRA_FORA[e.triagem.regra] || 'fora da triagem')
      : (e.triagem.motivo || 'fora da triagem');
  const sub = [cam && cam.name, extra.faixa,
    // com o motivo da triagem logo acima, "confiança baixa (56%)" seria a mesma
    // frase duas vezes: aqui fica só o número
    e.score ? (incerto && !fora ? `confiança baixa (${Math.round(e.score * 100)}%)` : `${Math.round(e.score * 100)}%`) : null,
    e.meta && e.meta.casaVazia ? 'casa vazia' : null].filter(Boolean).join(' · ');
  // com camera, o alerta abre a gravacao daquele instante; sem (chegou/saiu),
  // nao ha o que abrir
  const temVideo = !!cam && COM_VIDEO.has(e.type);
  const acao = extra.sessao ? 'abrir a lista' : 'ver a gravação';
  const descricao = e.meta && e.meta.descricao;
  return `<article class="alerta tipo-${e.type} ${extra.novo ? 'novo' : ''} ${temVideo || extra.sessao ? 'com-video' : ''} ${incerto ? 'incerto' : ''} ${fora ? 'filtrado' : ''} ${extra.classe || ''}"
      data-id="${escapa(e.id)}" ${extra.sessao ? `data-sessao="${escapa(extra.sessao)}"` : ''}
      ${temVideo || extra.sessao ? `role="button" tabindex="0" aria-label="${escapa((e.text || e.type) + ' — ' + acao)}"` : ''}>
      ${e.snap ? `<img alt="" data-snap="${escapa(e.snap)}">`
        : `<div class="marca">${ICONE_ALERTA[e.type] || '🔔'}</div>`}
      <div class="corpo">
        <p class="titulo">${escapa(e.text || e.type)}${extra.vezes ? ` <span class="vezes">${extra.vezes}×</span>` : ''}</p>
        ${descricao ? `<p class="descricao">${escapa(descricao.charAt(0).toUpperCase() + descricao.slice(1))}</p>` : ''}
        ${fora ? `<p class="fora-triagem">${extra.sessao ? 'Não viraram' : 'Não virou'} alerta: ${escapa(fora)}</p>` : ''}
        ${sub ? `<p class="sub">${escapa(sub)}</p>` : ''}
      </div>
      <div class="lado">
        <span class="quando">${quandoCurto(e.t)}</span>
        ${temVideo ? `<button type="button" class="ico clipe" data-clipe="${escapa(e.id)}" aria-label="Compartilhar o vídeo deste alerta">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4m0 0L8 8m4-4l4 4M6 12v6a2 2 0 002 2h8a2 2 0 002-2v-6"/></svg></button>` : ''}
      </div>
    </article>`;
}

function renderFeed(eventos) {
  feedAtual = eventos;
  const alvo = $('#feedList');
  if (!eventos.length) {
    alvo.innerHTML = `<p class="alert-vazio">${feedModo === 'tudo' ? 'Nada registrado ainda.' : 'Nenhum alerta ainda.'}</p>`;
    return;
  }
  const partes = [];
  let dia = '';
  for (const g of sessoes(eventos)) {
    const e = g.itens[0];   // o mais novo representa a sessao
    const d = rotuloDia(e.t);
    if (d !== dia) { partes.push(`<h3 class="alert-dia">${escapa(d)}</h3>`); dia = d; }
    const novo = g.itens.some(x => !x.seen);
    if (g.itens.length === 1) { partes.push(cartaoAlerta(e, { novo })); continue; }
    // a descricao da IA mais recente da sessao vale para o cartao
    const comDescricao = g.itens.find(x => x.meta && x.meta.descricao);
    const rep = comDescricao ? Object.assign({}, e, { meta: Object.assign({}, e.meta, { descricao: comDescricao.meta.descricao }) }) : e;
    const aberta = abertas.has(g.chave + e.id);
    partes.push(cartaoAlerta(rep, { novo, sessao: g.chave + e.id, vezes: g.itens.length,
      faixa: `das ${horaMin(g.inicio)} às ${horaMin(e.endT || e.t)}`, classe: aberta ? 'sessao aberta' : 'sessao' }));
    if (aberta) {
      partes.push(`<div class="sessao-itens">${g.itens.map(x => cartaoAlerta(x, { novo: !x.seen, classe: 'sub-item' })).join('')}</div>`);
    }
  }
  alvo.innerHTML = partes.join('');
  // as fotos vão por token de mídia no caminho (o <img> de outra origem não
  // manda o cookie da sessão)
  for (const img of alvo.querySelectorAll('img[data-snap]')) {
    mediaUrl(`events/${encodeURIComponent(img.dataset.snap)}/snap`)
      .then(u => { img.src = u; })
      .catch(() => { img.remove(); });
  }
  // na auditoria ninguem "leu" alerta nenhum: marcar tudo como visto ali
  // apagaria o numero vermelho de quem so foi conferir o que ficou de fora
  if (feedModo === 'alertas') marcarVistos(eventos);
}

// ---- auditoria ---------------------------------------------------------------
function trocarModo(modo) {
  if (modo === feedModo) return;
  feedModo = modo;
  abertas.clear();
  renderModo();
  $('#feedList').innerHTML = '<p class="alert-vazio">Carregando…</p>';
  abrirAlertas();
}
function renderModo() {
  const tudo = feedModo === 'tudo';
  for (const b of $('#feedModo').querySelectorAll('[data-modo]')) {
    b.setAttribute('aria-selected', String(b.dataset.modo === feedModo));
  }
  $('#feedTitulo').textContent = tudo ? 'Tudo o que foi registrado' : 'Últimos alertas';
  const nota = $('#feedNota');
  nota.hidden = !tudo;
  nota.textContent = tudo
    ? 'Tudo o que as câmeras registraram, inclusive o que a triagem deixou de fora (com o motivo). Os limites ficam em Ajustes → Detecção.'
    : '';
}
$('#feedModo').addEventListener('click', (e) => {
  const b = e.target.closest('[data-modo]');
  if (b) trocarModo(b.dataset.modo);
});

// ---- do alerta ao video ------------------------------------------------------
// Tocar no alerta abre as gravacoes daquela camera 10 s antes do evento. O
// horario do alerta e o da ANALISE do quadro, que chega uns 5 s atrasado (stream
// + intervalo de amostragem): medido em 18/09, foto com 22:16:03 no relogio da
// camera virou alerta das 22:16:08. Com 5 s de folga a pessoa ficava na beirada.
function abrirGravacaoDoAlerta(ev) {
  if (!ev || !state.cameras.some(c => c.id === ev.camId)) return;
  if (state.recCam !== ev.camId) {
    state.recCam = ev.camId;
    renderRecCams();
    tl.cancelLoad();
    closePlayer();
    tl.clearCells();
  }
  state.irPara = ev.t - 10000;
  showTab('rec');
}
$('#feedList').addEventListener('click', (e) => {
  const botao = e.target.closest('[data-clipe]');
  if (botao) { compartilharClipe(botao); return; }
  const art = e.target.closest('.alerta.com-video');
  if (!art) return;
  // cartao de sessao: abre/fecha a lista em vez de ir ao video
  if (art.dataset.sessao) {
    if (abertas.has(art.dataset.sessao)) abertas.delete(art.dataset.sessao); else abertas.add(art.dataset.sessao);
    renderFeed(feedAtual);
    return;
  }
  abrirGravacaoDoAlerta(feedAtual.find(x => x.id === art.dataset.id));
});
$('#feedList').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const art = e.target.closest('.alerta.com-video');
  if (!art || e.target.closest('[data-clipe]')) return;
  e.preventDefault();
  art.click();
});

// Compartilhar o clipe (MP4 H.264, uns 15 s): o PC de casa corta da gravacao na
// hora. O share do celular exige que o toque seja recente; se o corte demorar
// e o navegador recusar, o clipe fica pronto no botao e o segundo toque manda.
const clipesProntos = new Map();   // id -> File
async function compartilharClipe(botao) {
  const id = botao.dataset.clipe;
  const pronto = clipesProntos.get(id);
  if (pronto) return enviarClipe(pronto, botao);
  if (botao.dataset.estado === 'preparando') return;
  botao.dataset.estado = 'preparando';
  toast('Preparando o vídeo no PC de casa…');
  try {
    const r = await fetch(`${API}/api/events/${encodeURIComponent(id)}/clip`, { credentials: 'include' });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw new Error(j.error || `O PC de casa respondeu ${r.status}.`);
    }
    const nome = decodeURIComponent((/filename\*=UTF-8''([^;]+)/.exec(r.headers.get('content-disposition') || '') || [])[1] || `alerta-${id}.mp4`);
    const arquivo = new File([await r.blob()], nome, { type: 'video/mp4' });
    clipesProntos.set(id, arquivo);
    botao.dataset.estado = 'pronto';
    await enviarClipe(arquivo, botao);
  } catch (ex) {
    delete botao.dataset.estado;
    toast(ex.message);
  }
}
async function enviarClipe(arquivo, botao) {
  if (navigator.canShare && navigator.canShare({ files: [arquivo] })) {
    try { await navigator.share({ files: [arquivo], title: arquivo.name }); return; }
    catch (ex) {
      if (ex.name === 'AbortError') return;            // a pessoa desistiu
      if (ex.name === 'NotAllowedError') { toast('Vídeo pronto: toque de novo para compartilhar.'); return; }
    }
  }
  // sem share (computador): baixa
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(arquivo), download: arquivo.name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  if (botao) toast('Vídeo baixado.');
}

// Viu, esta lido: com a aba de alertas na tela por um instante, os novos
// contam como lidos (so para quem esta olhando -- cada pessoa tem os seus).
// O destaque ambar fica ate a proxima atualizacao, para dar tempo de notar
// quais eram os novos.
let vistosTimer = null;
function marcarVistos(eventos) {
  clearTimeout(vistosTimer);
  if (!eventos.some(e => !e.seen)) return;
  vistosTimer = setTimeout(async () => {
    if (state.tab !== 'alerts' || document.hidden) return;
    try {
      const r = await api('events/seen', { method: 'POST', body: { ids: eventos.map(e => e.id) } });
      const badge = $('#alertBadge');
      badge.hidden = !r.naoVistos;
      badge.textContent = r.naoVistos > 99 ? '99+' : String(r.naoVistos || '');
    } catch (ex) { /* fica para a proxima olhada */ }
  }, 1500);
}

async function abrirAlertas() {
  try {
    const r = await api(feedModo === 'tudo' ? 'events?limit=250&tudo=1' : 'events?limit=150');
    renderFeed(r.items || []);
    const badge = $('#alertBadge');
    badge.hidden = !r.naoVistos;
    badge.textContent = r.naoVistos > 99 ? '99+' : String(r.naoVistos || '');
    const pr = await api('presence?view=1');
    renderCasa(pr);
  } catch (ex) { if (ex.status !== 401) toast(ex.message); }
}


// ---- avisos no celular ------------------------------------------------------
// Só funciona em HTTPS. No **iPhone** ainda exige "Adicionar à Tela de Início":
// o Safari não deixa um site comum pedir notificação. No **Android** não exige —
// instalar só dá o ícone e a janela sem barra. A dica diz qual é o seu caso, em
// vez de deixar um botão que falha sem explicação.
const noIphone = /iPad|iPhone|iPod/.test(navigator.userAgent);
const noAndroid = /Android/.test(navigator.userAgent);
const instalado = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// O Android avisa quando o app pode ser instalado; guardamos o evento para
// oferecer um botão de verdade, em vez de mandar o usuário caçar no menu ⋮.
let promptInstalar = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  promptInstalar = e;
  $('#btnInstalar').hidden = false;
});
window.addEventListener('appinstalled', () => {
  promptInstalar = null;
  $('#btnInstalar').hidden = true;
  toast('App instalado. Abra pelo ícone para receber os avisos.');
});
$('#btnInstalar').addEventListener('click', async () => {
  if (!promptInstalar) return;
  promptInstalar.prompt();
  const escolha = await promptInstalar.userChoice.catch(() => ({ outcome: 'dismissed' }));
  if (escolha.outcome === 'accepted') { promptInstalar = null; $('#btnInstalar').hidden = true; }
});

function pushPossivel() {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window;
}
function bytesDaChave(b64) {
  const s = (b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}

async function prepararAvisos() {
  const botao = $('#btnPush'), dica = $('#pushHint');
  if (!pushPossivel()) {
    botao.hidden = true;
    dica.textContent = !window.isSecureContext
      ? 'Os avisos exigem HTTPS. Abra o painel pelo endereço do túnel, não pelo IP da rede local.'
      : noIphone && !instalado
        ? 'No iPhone, toque em Compartilhar › Adicionar à Tela de Início e abra o painel por esse ícone.'
        : 'Este navegador não faz notificação web.';
    return;
  }
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    // o worker precisa saber o endereço do servidor de casa para buscar a foto
    // do alerta quando o app estiver fechado
    const c = await caches.open('nvr-config');
    await c.put('/api-base', new Response(API));
    await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    botao.hidden = false;
    botao.textContent = sub ? 'Desativar' : 'Ativar';
    dica.textContent = sub
      ? (instalado || !promptInstalar
        ? 'Este aparelho recebe avisos de pessoa detectada e de quem chega em casa.'
        : 'Recebendo avisos. Instale o app para abrir direto pelo ícone.')
      : noIphone && !instalado
        ? 'No iPhone, adicione à Tela de Início antes de ativar.'
        : noAndroid && !instalado
          ? 'Pode ativar já. Instalar o app é opcional: dá ícone próprio e tela cheia.'
          : 'Ligue para receber aviso quando alguém aparecer nas câmeras.';
  } catch (ex) {
    botao.hidden = true;
    dica.textContent = `Não consegui preparar os avisos: ${ex.message}`;
  }
}

$('#btnPush').addEventListener('click', async () => {
  const botao = $('#btnPush');
  botao.disabled = true;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const atual = await reg.pushManager.getSubscription();
    if (atual) {
      await api('push/unsubscribe', { method: 'POST', body: { endpoint: atual.endpoint } });
      await atual.unsubscribe();
      toast('Avisos desligados neste aparelho');
    } else {
      if (await Notification.requestPermission() !== 'granted') {
        toast('Você precisa permitir as notificações.');
        return;
      }
      const { chavePublica } = await api('push/key');
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: bytesDaChave(chavePublica)
      });
      await api('push/subscribe', {
        method: 'POST',
        body: { subscription: sub.toJSON(),
          apelido: noIphone ? 'iPhone' : noAndroid ? 'Android' : (navigator.platform || 'aparelho') }
      });
      toast('Pronto: os avisos chegam neste aparelho');
    }
    await prepararAvisos();
  } catch (ex) {
    toast(`Não consegui: ${ex.message}`);
  } finally { botao.disabled = false; }
});

// Abrir pela notificação cai direto nos alertas.
window.addEventListener('hashchange', () => {
  if (location.hash === '#alertas' && state.tab !== 'alerts') showTab('alerts');
});
