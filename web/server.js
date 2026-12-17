'use strict';
// ============================================================================
//  camera-nvr / painel web  -  servidor HTTP nativo (Node, zero dependencias).
//  Controla gravacao 24/7, retencao, pasta destino, ao vivo e start/stop sync.
//  RODA NO WINDOWS (o WSL nao alcança a LAN das cameras).
// ============================================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const url = require('url');

const configLib = require('./lib/config');
const Recorder = require('./lib/recorder');
const LiveManager = require('./lib/live');
const storage = require('./lib/storage');
const { Go2rtc, streamName, proxyHttp, proxyUpgrade } = require('./lib/go2rtc');
const Controls = require('./lib/controls');
const Playback = require('./lib/playback');
const Clipes = require('./lib/clip');
const Thumbs = require('./lib/thumbs');
const Tunnel = require('./lib/tunnel');
const Events = require('./lib/events');
const Yolo = require('./lib/yolo');
const Detector = require('./lib/detect');
const Triagem = require('./lib/triagem');
const Presence = require('./lib/presence');
const Push = require('./lib/push');
const Saude = require('./lib/saude');
const Ia = require('./lib/ia');
const discover = require('./lib/discover');
const Hub = require('./lib/hub');
const regrasLib = require('./lib/regras');
const Telegram = require('./lib/telegram');
const Email = require('./lib/email');
const wsLib = require('./lib/ws');

// A interface e a mesma do painel publicado (pasta painel/, ao lado desta): em
// casa ela sai daqui mesmo, sem internet e sem hub. So os arquivos de tela --
// nada de painel/api (o codigo do hub) nem dos scripts.
const PAINEL = [process.env.NVR_PAINEL, path.join(__dirname, '..', 'painel'), path.join(__dirname, 'painel')]
  .find(p => p && fs.existsSync(path.join(p, 'index.html'))) || path.join(__dirname, '..', 'painel');
const ESTATICOS = /^\/(index\.html|app\.js|ajustes\.js|style\.css|ajustes\.css|sw\.js|manifest\.json|icon-[a-z0-9-]+\.png|vendor\/[a-z0-9.-]+\.m?js)$/;
const LOG_MAX = 300;
const logs = [];
function log(tag, msg) {
  const line = { t: Date.now(), tag, msg };
  logs.push(line); if (logs.length > LOG_MAX) logs.shift();
  console.log(`[${tag}] ${msg}`);
}

let cfg = configLib.load();
const getConfig = () => cfg;
const recorder = new Recorder(getConfig, log);
const live = new LiveManager(getConfig, log);
const go2rtc = new Go2rtc(getConfig, log);
const controls = new Controls(getConfig, log);
const playback = new Playback(getConfig, log);
const clipes = new Clipes(getConfig, log);
const thumbs = new Thumbs(getConfig, log);
const tunnel = new Tunnel(getConfig, log);

// Grava um pedaco da config sem mexer no resto (o push guarda as chaves VAPID
// que ele mesmo cria no primeiro uso).
const saveParcial = (patch) => { Object.assign(cfg, patch); cfg = configLib.save(cfg); return cfg; };

const events = new Events(getConfig, log);
const yolo = new Yolo(getConfig, log);
const detector = new Detector(getConfig, log, events, yolo);
const triagem = new Triagem(getConfig, log);
const presence = new Presence(getConfig, log, events);
const push = new Push(getConfig, saveParcial, log);
const saude = new Saude(getConfig, log, { events, recorder, presence });
const ia = new Ia(getConfig, log);
const telegram = new Telegram(getConfig, log);
const email = new Email(getConfig, log);
const hub = new Hub(getConfig, saveParcial, log);

// antes de gravar: camera em privacidade nao pode gravar nem os segundos ate a
// primeira varredura da rede (emPrivacidade e declarada mais abaixo)
recorder.ativa = (cam) => !emPrivacidade(cam);
detector.ativa = (cam) => !emPrivacidade(cam);
if (cfg.recordOnStart) recorder.start();
go2rtc.start();
tunnel.start();

// O go2rtc precisa estar de pe para o detector conseguir um quadro; alem disso
// nao adianta detectar antes de a camera estar publicando.
// Todo alerta de pessoa guarda se a casa estava vazia naquela hora: e o que
// decide o aviso das cameras "so com a casa vazia" e o que o feed mostra depois.
events.enriquecer = (ev) => {
  if (!['person', 'vehicle', 'animal'].includes(ev.type)) return null;
  const vazia = presence.casaVazia();
  return vazia == null ? null : { casaVazia: vazia };
};
// Quem vira alerta e quem fica so no registro. Tudo continua gravado: a
// auditoria do painel (Alertas -> Tudo) le a mesma lista com `tudo=1`.
//
// As regras da casa entram em volta da triagem: uma regra de "so registro"
// corta antes (nem gasta a cota por hora); as outras so valem para o que a
// triagem aprovou, e o destino escolhido viaja no proprio evento.
events.triar = (ev) => regrasLib.triar(cfg.regras, triagem, ev);

events.load()
  .then(() => { detector.start(); presence.start(); saude.start(); })
  .catch(e => log('err', `alertas nao subiram: ${e.message}`));

// Evento novo (nao a repeticao do mesmo alguem parado) vira aviso no celular.
events.on('event', async (ev) => {
  // barrado na triagem: fica no registro para a auditoria e nao toca ninguem
  // (tambem nao gasta descricao de IA, que so vale a pena no que sera lido)
  if (ev.triagem && ev.triagem.passa === false) return;
  const camEv = ev.camId && cfg.cameras.find(c => c.id === ev.camId);
  const vazia = ev.meta && ev.meta.casaVazia;
  const destino = ev.triagem && ev.triagem.destino;
  let canais = ['push'];
  if (destino) {
    // Uma regra da casa decidiu: ela vale mais que os interruptores de Avisos,
    // que o "so registrar" da camera e que o horario de silencio.
    if (destino !== 'aviso') return;
    canais = ev.triagem.canais || [];
  } else {
    if (!push.quer(ev.type)) return;
    // camera marcada como "so registrar": entra no feed, nao toca o celular
    if (camEv && camEv.notify === false) return;
    // "so com a casa vazia": com alguem em casa, fica so no feed. Sem saber
    // (servidor acabou de subir, ninguem cadastrado), avisa.
    if (camEv && camEv.notifyWhen === 'empty' && ev.type === 'person' && vazia === false) return;
  }
  // Sem regra o aviso sai so pelo push, como sempre; Telegram e e-mail so
  // entram quando uma regra marca o canal (e ele esta configurado).
  // Regra que pede um canal ainda por configurar cai no push quando nenhum dos
  // canais dela funciona: um "aviso" nao pode sumir calado.
  const vaiTelegram = canais.includes('telegram') && telegram.ligado();
  const vaiEmail = canais.includes('email') && email.ligado();
  const vaiPush = canais.includes('push') || (canais.length > 0 && !vaiTelegram && !vaiEmail);
  if (!vaiPush && !vaiTelegram && !vaiEmail) return;
  const emCasa = presence.state().quantos;
  const titulo = ['person', 'vehicle', 'animal'].includes(ev.type)
    ? (ev.zone || nomeCamera(ev.camId) || 'Movimento') + (vazia ? ' · casa vazia' : '')
    : ({ tamper: 'Câmera sem imagem', offline: 'Câmera sem sinal', online: 'Câmera voltou',
      disco: 'Disco quase cheio', resumo: 'Resumo do dia', portao: 'Portão aberto' })[ev.type] || 'Casa';
  let corpo = ev.type === 'arrival' || ev.type === 'departure'
    ? `${ev.text} · ${emCasa} em casa` : ev.text;
  // IA: so para alerta de pessoa que VAI tocar um celular (nao gasta com o que
  // fica so no feed). O aviso espera no maximo 6 s; se a descricao chegar
  // depois, ela ainda fica gravada no alerta (aparece no painel).
  if (ev.type === 'person' && ev.snap && ia.ligada() && ((vaiPush && push.assinaturas.length) || vaiTelegram || vaiEmail)) {
    const fp = events.snapPath(ev.snap);
    const pedido = (fp ? ia.descreverArquivo(fp) : Promise.resolve(null)).then((descricao) => {
      if (descricao) events.anotar(ev, { descricao });
      return descricao;
    });
    const descricao = await Promise.race([pedido, new Promise(r => setTimeout(() => r(null), 6000))]);
    if (descricao) corpo = descricao.charAt(0).toUpperCase() + descricao.slice(1);
  }
  // A foto vai como caminho com token de midia: o aviso chega no celular fora de
  // casa, onde nao ha cookie de sessao para uma imagem de outra origem.
  if (vaiPush) push.enviar({
    titulo, corpo, tipo: ev.type, id: ev.id, t: ev.t, camId: ev.camId,
    snap: ev.snap || null,
    snapUrl: ev.snap ? `/api/t/${mediaToken('morador')}/events/${encodeURIComponent(ev.snap)}/snap` : null
  }).catch(e => log('push', `falha ao enviar: ${e.message}`));
  // No Telegram a foto vai anexada (o arquivo, nao um link): quem esta no grupo
  // nao tem sessao no painel para abrir uma URL de dentro de casa.
  if (vaiTelegram) telegram.enviar({ titulo, corpo, foto: ev.snap ? events.snapPath(ev.snap) : null });
  if (vaiEmail) email.enviar({ titulo, corpo, foto: ev.snap ? events.snapPath(ev.snap) : null });
});

// A cada varredura de presenca: aprende o MAC das cameras que ainda nao tem e
// reencontra a que mudou de IP. Nenhum pacote extra na rede -- so olha a tabela
// ARP que a presenca acabou de ler.
// ---- privacidade ------------------------------------------------------------
// Camera com `privacy`: desligada enquanto tiver morador em casa. Antes da
// primeira varredura fica desligada (na duvida, respeita quem mora); sem nenhum
// morador com aparelho cadastrado a opcao nao tem como funcionar e a camera
// segue normal -- o painel avisa isso ao lado da opcao.
function emPrivacidade(cam) {
  if (!cam || !cam.privacy) return false;
  if (!(cfg.people || []).some(p => (p.macs || []).length)) return false;
  return presence.casaVazia() !== true;
}
const privadas = () => cfg.cameras.filter(emPrivacidade).map(c => c.id);
// o ponto de partida e o estado de agora (antes da primeira varredura a camera
// ja nasce privada): comecando de '' a primeira mudanca passava despercebida
let privadasAntes = privadas().join(',');
function sincronizarPrivacidade() {
  const agora = privadas().join(',');
  if (agora === privadasAntes) return;
  const antes = new Set(privadasAntes ? privadasAntes.split(',') : []);
  privadasAntes = agora;
  for (const cam of cfg.cameras) {
    const esta = emPrivacidade(cam);
    if (esta && !antes.has(cam.id)) log('priv', `${cam.id}: tem morador em casa, camera desligada`);
    if (!esta && antes.has(cam.id)) log('priv', `${cam.id}: casa vazia, camera religada`);
  }
  recorder.sync();
  detector.sync();
  // quem ja estava assistindo ao vivo cai na hora (o HLS morre sozinho: os
  // pedidos seguintes levam 423)
  for (const id of privadas()) {
    for (const s of socketsAoVivo.get(id) || []) s.destroy();
  }
}
const socketsAoVivo = new Map();   // camId -> Set(socket) do ao vivo por WebSocket
presence.depoisDaVarredura = sincronizarPrivacidade;
const MSG_PRIVACIDADE = 'Câmera em privacidade: tem morador em casa. Ela volta sozinha quando a casa esvaziar.';

presence.aoVarrer = (vistos) => {
  const mudancas = discover.reconciliar(cfg.cameras, vistos);
  if (!mudancas.length) return;
  for (const m of mudancas) {
    const cam = cfg.cameras.find(c => c.id === m.id);
    if (!cam) continue;
    if (m.tipo === 'mac') { cam.mac = m.mac; log('cam', `${cam.id}: MAC aprendido (${m.mac})`); continue; }
    log('cam', `${cam.id}: a camera mudou de IP (${m.de} -> ${m.para}); religando`);
    events.add({ type: 'note', camId: cam.id, text: `${cam.name} mudou de IP (${m.de} → ${m.para}) e foi reencontrada` });
    cam.ip = m.para;
  }
  cfg = configLib.save(cfg);
  if (mudancas.some(m => m.tipo === 'ip')) {
    go2rtc.sync();
    detector.sync();
    for (const m of mudancas) if (m.tipo === 'ip') { controls.forget(m.id); recorder.reiniciar(m.id, 'IP novo'); }
  }
};

function nomeCamera(id) {
  const c = cfg.cameras.find(x => x.id === id);
  return c ? c.name : null;
}

// retencao: roda no boot e depois a cada 6h. As miniaturas vao depois, para
// encontrarem as gravacoes ja apagadas e sairem junto.
const sweep = () => storage.cleanup(getConfig(), log)
  .then(() => thumbs.prune(getConfig()))
  .then(() => events.prune(getConfig()))
  .catch(e => log('err', `retencao: ${e.message}`));
sweep();
setInterval(sweep, 6 * 3600 * 1000).unref();

// Suspender/hibernar o PC congela tudo: ao voltar, os sockets RTSP ja morreram
// mas o ffmpeg e o go2rtc nao percebem e ficam sem gravar. O salto do relogio
// entre dois tiques denuncia a suspensao; ai e so subir a captura de novo.
const TICK_MS = 15000;
const SUSPEND_MS = 90000;
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const gap = now - lastTick;
  lastTick = now;
  if (gap < SUSPEND_MS) return;
  log('sys', `o PC ficou ${Math.round(gap / 1000)}s parado (suspensao?); religando captura`);
  recorder.restartAll('volta da suspensao');
  go2rtc.restart();
  // as conexoes de alarme das cameras tambem ficaram penduradas
  detector.stop(); detector.start();
}, TICK_MS).unref();

// ---- auth (opcional) --------------------------------------------------------
// Cada sessao sabe QUEM e e com que papel: a senha do gravador vale como dono;
// quem entra pelo hub (login Google) traz o papel que o dono da casa deu.
// Sessao do hub dura pouco (2 h) de proposito: e o que faz tirar alguem da casa
// no hub valer aqui sem o gravador ter de perguntar nada -- o painel troca um
// token novo a cada abertura.
const sessions = new Map();   // token -> { papel, email, exp }
const SESSAO_SENHA_MS = 30 * 86400 * 1000;
const SESSAO_HUB_MS = 2 * 3600 * 1000;
function newToken() { return crypto.randomBytes(24).toString('hex'); }
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  });
  return out;
}
// Requisicao que chegou pelo Cloudflare Tunnel (o cloudflared conecta de localhost
// e sempre manda CF-Connecting-IP).
function viaTunnel(req) {
  return /^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress || '') && !!req.headers['cf-connecting-ip'];
}
// Token curto para midia (HLS, foto): o player nativo do iPhone nem sempre manda o
// cookie. Vai no caminho (/api/t/<token>/...) para as URLs relativas dos playlists
// herdarem o token. Vale 1h e deixa de valer quando o servidor reinicia.
const MEDIA_SECRET = crypto.randomBytes(32);
const MEDIA_TTL_MS = 3600 * 1000;
// O papel vai assinado dentro do token: sem isso um convidado pedia um token de
// midia e abria gravacao por /api/t/<token>/recordings/..., contornando a regra.
function mediaToken(papel = 'dono') {
  const exp = String(Date.now() + MEDIA_TTL_MS);
  const corpo = `${exp}.${papel}`;
  return `${corpo}.${crypto.createHmac('sha256', MEDIA_SECRET).update(corpo).digest('base64url')}`;
}
// Devolve o papel do token, ou null se nao vale.
function mediaTokenValid(token) {
  const [exp, papel, sig] = String(token || '').split('.');
  if (!exp || !papel || !sig || Number(exp) < Date.now()) return null;
  const want = crypto.createHmac('sha256', MEDIA_SECRET).update(`${exp}.${papel}`).digest('base64url');
  const ok = sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
  return ok ? papel : null;
}
// So estas rotas GET aceitam o token de midia.
function isMediaRoute(parts) {
  return (parts[1] === 'recordings' && parts[2] && (parts[3] === 'play' || parts[3] === 'download' || parts[3] === 'thumb')) ||
    (parts[1] === 'cameras' && parts[2] && (parts[3] === 'snapshot' || parts[3] === 'hls')) ||
    (parts[1] === 'events' && parts[2] && (parts[3] === 'snap' || parts[3] === 'clip'));
}

// CORS: o painel na Vercel (outra origem do mesmo site) chama esta API com cookie.
function applyCors(req, res) {
  const origin = req.headers.origin;
  if (!origin || !(cfg.allowedOrigins || []).includes(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  // o painel le o nome do clipe daqui (ver /api/events/:id/clip)
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  res.setHeader('Vary', 'Origin');
  return true;
}

// Quem esta pedindo, ou null. Sem senha configurada, a rede de casa inteira e
// dona (como sempre foi); pelo tunel, so com sessao.
function sessaoDe(req) {
  if (req.mediaAuthed) return { papel: req.mediaPapel || 'convidado' };
  const c = parseCookies(req);
  const s = c.nvr_session && sessions.get(c.nvr_session);
  if (s && s.exp > Date.now()) return s;
  if (s) sessions.delete(c.nvr_session);
  if (!cfg.password && !viaTunnel(req)) return { papel: 'dono', via: 'rede' };
  return null;
}
function isAuthed(req) { return !!sessaoDe(req); }

// O que cada papel pode. Dono: tudo. Morador: ver tudo e usar as cameras (luz,
// mover, falar), mas nao mexer na configuracao. Convidado: so o ao vivo.
function pode(s, parts, method) {
  if (!s) return false;
  if (s.papel === 'dono') return true;
  const r = parts[1], cam = parts[3];
  const configuracao = r === 'settings' || r === 'sync' || r === 'cleanup' || r === 'people' || r === 'ia' || r === 'telegram' || r === 'email' ||
    r === 'discover' || r === 'detect' || (r === 'hub' && parts[2] === 'vincular') ||
    (r === 'presence' && parts[2] === 'scan') || (r === 'push' && parts[2] === 'test') ||
    (r === 'cameras' && method !== 'GET' && (!parts[2] || !cam || cam === 'zones' || cam === 'reboot'));
  if (configuracao) return false;
  if (s.papel === 'morador') return true;
  // convidado
  return (r === 'state' && method === 'GET') || r === 'media-token' || r === 'live' ||
    (r === 'cameras' && parts[2] && method === 'GET' && (cam === 'snapshot' || cam === 'hls' || cam === 'controls'));
}
function novaSessao(dados, ms) {
  const tok = newToken();
  sessions.set(tok, Object.assign({}, dados, { exp: Date.now() + ms }));
  return tok;
}

// Limite de tentativas de login por IP. Atras do Cloudflare Tunnel o IP real vem
// no header CF-Connecting-IP, que so e confiavel quando a conexao sai do proprio PC.
const LOGIN_MAX = 5, LOGIN_WINDOW_MS = 15 * 60 * 1000;
const loginFails = new Map(); // ip -> { n, until }
function clientIp(req) {
  const peer = req.socket.remoteAddress || '';
  const local = /^(::1|127\.|::ffff:127\.)/.test(peer);
  return (local && req.headers['cf-connecting-ip']) || peer;
}
function loginBlocked(ip) {
  const f = loginFails.get(ip);
  if (f && f.until < Date.now()) { loginFails.delete(ip); return false; }
  return !!f && f.n >= LOGIN_MAX;
}
function loginFailed(ip) {
  const now = Date.now(), f = loginFails.get(ip);
  if (!f || f.until < now) loginFails.set(ip, { n: 1, until: now + LOGIN_WINDOW_MS });
  else f.n++;
}
function safeEqual(a, b) {
  const h = s => crypto.createHash('sha256').update(String(s == null ? '' : s)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

// Um WebSocket aberto por outro site levaria o cookie do painel junto (CSWSH):
// so aceita a mesma origem ou as liberadas em allowedOrigins (ex.: o painel na Vercel).
function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const o = new URL(origin);
    return o.host === req.headers.host || (cfg.allowedOrigins || []).includes(o.origin);
  } catch (_) { return false; }
}

// ---- helpers HTTP -----------------------------------------------------------
function json(res, code, obj) {
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': b.length });
  res.end(b);
}
function readBody(req) {
  return new Promise((resolve) => {
    let d = ''; let tooBig = false;
    req.on('data', c => { d += c; if (d.length > 1e6) { tooBig = true; req.destroy(); } });
    req.on('end', () => { if (tooBig) return resolve({}); try { resolve(d ? JSON.parse(d) : {}); } catch (_) { resolve({}); } });
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.map': 'application/json', '.mjs': 'text/javascript; charset=utf-8' };
// Versao de cada estatico = mtime do arquivo. Entra como ?v=... nos links do
// index.html, porque o `Cache-Control: no-cache` daqui NAO sobrevive ao caminho:
// o Cloudflare reescreve para `max-age=14400`, e o navegador fica 4 h com o CSS
// antigo enquanto ja recebeu o HTML novo -- exatamente o que quebra a tela.
// Com a versao na URL, um arquivo novo e outra URL, e nao ha cache que atrapalhe.
function versaoDe(nome) {
  try { return Math.floor(fs.statSync(path.join(PAINEL, nome)).mtimeMs).toString(36); }
  catch (_) { return '0'; }
}

function serveStatic(res, file, versionado) {
  const ext = path.extname(file).toLowerCase();
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    let corpo = data;
    if (ext === '.html') {
      // data-local: o painel sabe que veio do proprio gravador (API na mesma
      // origem, sem hub no meio)
      corpo = Buffer.from(String(data)
        .replace('<html lang="pt-BR">', '<html lang="pt-BR" data-local="1">')
        .replace(/(href|src)="\/(style\.css|app\.js|ajustes\.css)"/g,
          (_, attr, arq) => `${attr}="/${arq}?v=${versaoDe(arq)}"`));
    }
    // Cache longo SO quando a URL traz ?v=: ai um arquivo novo e outra URL.
    // Sem versao (sw.js, manifest, um link antigo) fica no-cache, senao o
    // navegador poderia guardar um ano de um endereco que nunca muda.
    const cache = ext === '.html' ? 'no-store'
      : versionado ? 'public, max-age=31536000, immutable' : 'no-cache';
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': cache });
    res.end(corpo);
  });
}

// ---- API --------------------------------------------------------------------
async function handleApi(req, res, parts, query) {
  const method = req.method;

  // login/logout sao acessiveis sem sessao
  if (parts[1] === 'login' && method === 'POST') {
    const ip = clientIp(req);
    if (loginBlocked(ip)) return json(res, 429, { ok: false, error: 'muitas tentativas; tente de novo em 15 min' });
    const body = await readBody(req);
    if (cfg.password && safeEqual(body.password, cfg.password)) {
      loginFails.delete(ip);
      const tok = novaSessao({ papel: 'dono', via: 'senha' }, SESSAO_SENHA_MS);
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.setHeader('Set-Cookie', `nvr_session=${tok}; HttpOnly; Path=/; Max-Age=2592000; SameSite=Lax${secure}`);
      return json(res, 200, { ok: true });
    }
    loginFailed(ip);
    log('auth', `login recusado de ${ip}`);
    return json(res, 401, { ok: false, error: 'senha incorreta' });
  }
  if (parts[1] === 'logout' && method === 'POST') {
    const c = parseCookies(req); if (c.nvr_session) sessions.delete(c.nvr_session);
    res.setHeader('Set-Cookie', 'nvr_session=; HttpOnly; Path=/; Max-Age=0');
    return json(res, 200, { ok: true });
  }
  if (parts[1] === 'needs-auth') {
    const s = sessaoDe(req);
    return json(res, 200, { needsAuth: !!cfg.password, authed: !!s, papel: s ? s.papel : null, hub: hub.publico() });
  }

  // Token do hub (login Google) -> sessao aqui, sem senha. So a casa vinculada.
  if (parts[1] === 'hub' && parts[2] === 'sessao' && method === 'POST') {
    const b = await readBody(req);
    let quem;
    try { quem = await hub.entrar(b.token); }
    catch (e) { log('auth', `token do hub recusado: ${e.message}`); return json(res, 401, { error: e.message }); }
    const tok = novaSessao(Object.assign({ via: 'hub' }, quem), SESSAO_HUB_MS);
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `nvr_session=${tok}; HttpOnly; Path=/; Max-Age=${SESSAO_HUB_MS / 1000}; SameSite=Lax${secure}`);
    return json(res, 200, { ok: true, papel: quem.papel, nome: quem.nome });
  }

  // ---- HLS ao vivo: liberado se autenticado (video tags nao mandam header) --
  if (parts[1] === 'live' && parts[2]) {
    if (!isAuthed(req)) { res.writeHead(403); return res.end('forbidden'); }
    if (emPrivacidade(cfg.cameras.find(c => c.id === parts[2]))) return json(res, 423, { error: MSG_PRIVACIDADE, privacidade: true });
    // /api/live/:cam/:stream/arquivo  (0=HD, 1=SD). A qualidade vai no caminho
    // para que os .ts do playlist caiam na mesma sessao que o .m3u8.
    const camId = parts[2];
    const hasStream = parts[3] === '0' || parts[3] === '1';
    const stream = hasStream ? Number(parts[3]) : undefined;
    const file = (hasStream ? parts[4] : parts[3]) || 'stream.m3u8';
    if (file === 'stream.m3u8') live.ensure(camId, stream); else live.touch(camId, stream);
    const fp = live.filePath(camId, stream, file);
    if (!fp) { res.writeHead(404); return res.end('no session'); }
    // O primeiro .m3u8 so aparece depois que o ffmpeg fecha 2 segmentos: em HD
    // isso passa dos 5s. Segura a resposta ate ~20s antes de desistir.
    const tryServe = (attempt) => fs.readFile(fp, (err, data) => {
      if (err) {
        if (file.endsWith('.m3u8') && attempt < 100) return setTimeout(() => tryServe(attempt + 1), 200);
        res.writeHead(404); return res.end('not ready');
      }
      const type = file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      res.end(data);
    });
    return tryServe(0);
  }

  // dai pra frente exige auth, e o papel certo
  const sessao = sessaoDe(req);
  if (!sessao) return json(res, 401, { error: 'nao autenticado' });
  if (!pode(sessao, parts, method)) return json(res, 403, { error: 'seu papel nesta casa nao permite isso' });

  if (parts[1] === 'media-token' && method === 'GET' && !req.mediaAuthed) {
    return json(res, 200, { token: mediaToken(sessao.papel), ttlMs: MEDIA_TTL_MS, papel: sessao.papel });
  }

  // Vincular este gravador a uma casa do hub (so o dono, e so autenticado AQUI).
  if (parts[1] === 'hub' && parts[2] === 'vincular' && method === 'POST') {
    try {
      const h = await hub.vincular((await readBody(req)).token, req.headers.host);
      return json(res, 200, { ok: true, casa: h.casa, casaNome: h.casaNome });
    } catch (e) { return json(res, 400, { error: e.message }); }
  }
  if (parts[1] === 'hub' && parts[2] === 'vincular' && method === 'DELETE') {
    hub.desvincular();
    // as sessoes que vieram do hub deixam de valer junto com o vinculo
    for (const [t, s] of sessions) if (s.via === 'hub') sessions.delete(t);
    return json(res, 200, { ok: true });
  }

  if (parts[1] === 'state' && method === 'GET') {
    const disk = await storage.diskUsage(cfg);
    // `?view=1` e o painel no uso normal (ao vivo, alertas): para ele vai o
    // minimo. Sem `view`, e a aba Ajustes do dono -- ela precisa dos caminhos e
    // dos IPs, inclusive quando acessada de fora pelo
    // tunel, que e como o NVR e administrado longe de casa. Gatear por origem
    // quebrava exatamente esse caso (os campos viravam "undefined" na tela).
    // quem nao e dono recebe sempre a versao enxuta: sem isto bastava tirar o
    // ?view=1 da URL para ver caminhos, IPs e os MACs dos moradores
    const soVer = query.view === '1' || sessao.papel !== 'dono';
    // convidado ve o ao vivo, nao a vida da casa: sem alertas, sem quem esta em casa
    const soAoVivo = sessao.papel === 'convidado';
    return json(res, 200, {
      config: configLib.sanitize(cfg, !soVer),
      recording: recorder.isRunning(),
      cameras: recorder.status(),
      recordings: storage.recordingsSummary(cfg),
      live: live.status(),
      go2rtc: go2rtc.status(),
      tunnel: tunnel.status(),
      disk,
      detect: detector.status(),
      // A lista de aparelhos da LAN nunca vai aqui: ela so serve para cadastrar
      // um morador, e para isso o painel pede /api/presence na hora.
      presence: soAoVivo ? { pessoas: [], quantos: 0, desconhecidos: [] } : presence.state(!soVer, false),
      privacidade: privadas(),
      saude: soAoVivo ? null : saude.status(),
      ia: soVer ? undefined : ia.status(),
      telegram: soVer ? undefined : telegram.status(),
      email: soVer ? undefined : email.status(),
      events: soAoVivo ? [] : events.list({ limit: 20, quem: sessao.email }),
      eventsUnseen: soAoVivo ? 0 : events.unseen(sessao.email),
      // "32 filtrados hoje": e o que faz alguem abrir a auditoria
      triagem: soAoVivo ? null : Object.assign(events.resumoTriagem(), triagem.status()),
      papel: sessao.papel,
      push: { inscritos: push.lista(), chavePublica: push.chavePublica() },
      logs: soVer ? [] : logs.slice(-60)
    });
  }

  if (parts[1] === 'settings' && method === 'POST') {
    const b = await readBody(req);
    if (b.outBase != null) cfg.outBase = String(b.outBase);
    if (b.ffmpeg != null) cfg.ffmpeg = String(b.ffmpeg);
    if (b.retentionDays != null) cfg.retentionDays = Math.max(1, Number(b.retentionDays) || 7);
    if (b.minFreeGB != null) cfg.minFreeGB = Math.max(0, Number(b.minFreeGB) || 0);
    if (b.thumbCacheMB != null) cfg.thumbCacheMB = Math.max(0, Number(b.thumbCacheMB) || 0);
    if (b.segmentSeconds != null) cfg.segmentSeconds = Math.max(60, Number(b.segmentSeconds) || 3600);
    if (b.port != null) cfg.port = Number(b.port) || 8080;
    if (b.password != null) {
      cfg.password = String(b.password);
      if (!cfg.password) for (const [t, x] of sessions) if (x.via === 'senha') sessions.delete(t);
    }
    if (b.eventRetentionDays != null) cfg.eventRetentionDays = Math.max(1, Number(b.eventRetentionDays) || 30);
    if (b.yoloModel != null) cfg.yoloModel = String(b.yoloModel);
    if (b.detectMinScore != null) cfg.detectMinScore = Math.min(0.95, Math.max(0.05, Number(b.detectMinScore) || 0.45));
    if (b.detectCooldownMs != null) cfg.detectCooldownMs = Math.max(1000, Number(b.detectCooldownMs) || 4000);
    if (b.detectIntervalSec != null) cfg.detectIntervalSec = Math.min(60, Math.max(1, Number(b.detectIntervalSec) || 3));
    if (b.presenceIntervalSec != null) cfg.presenceIntervalSec = Math.max(20, Number(b.presenceIntervalSec) || 60);
    if (b.presenceSubnet != null) cfg.presenceSubnet = String(b.presenceSubnet);
    if (b.detectClasses != null) cfg.detectClasses = configLib.normalizeClasses(b.detectClasses);
    if (b.regras != null) cfg.regras = regrasLib.normalizar(b.regras);
    if (b.triagem != null && typeof b.triagem === 'object') {
      cfg.triagem = configLib.normalizeTriagem(Object.assign({}, cfg.triagem, b.triagem));
    }
    if (b.notify != null && typeof b.notify === 'object') cfg.notify = Object.assign({}, cfg.notify, b.notify);
    if (b.ia != null && typeof b.ia === 'object') {
      const atual = cfg.ia || {};
      cfg.ia = {
        ligado: b.ia.ligado != null ? !!b.ia.ligado : !!atual.ligado,
        // chave vazia no formulario = manter a que ja esta; remover e explicito
        chave: b.ia.removerChave ? '' : (typeof b.ia.chave === 'string' && b.ia.chave.trim() ? b.ia.chave.trim() : atual.chave || '')
      };
    }
    if (b.telegram != null && typeof b.telegram === 'object') {
      const atual = cfg.telegram || {};
      const novo = typeof b.telegram.token === 'string' ? b.telegram.token.trim() : '';
      if (novo && !Telegram.TOKEN.test(novo)) return json(res, 400, { error: 'esse não parece um token de bot (formato 123456:ABC…)' });
      // token vazio no formulario = manter o que ja esta; remover e explicito.
      // Trocar de bot zera a conversa: o id de um nao vale para o outro grupo.
      const token = b.telegram.removerToken ? '' : (novo || atual.token || '');
      const chatId = b.telegram.chatId != null ? String(b.telegram.chatId) : (novo && novo !== atual.token ? '' : atual.chatId || '');
      cfg.telegram = Telegram.normalizar({ token, chatId });
    }
    if (b.email != null && typeof b.email === 'object') {
      const atual = cfg.email || {};
      if (b.email.remover) cfg.email = null;
      else {
        const novo = Email.normalizar(Object.assign({}, atual, b.email, {
          // senha vazia no formulario = manter a que ja esta
          senha: typeof b.email.senha === 'string' && b.email.senha ? b.email.senha : atual.senha || ''
        }));
        if (!novo.host) return json(res, 400, { error: 'informe o servidor SMTP (ex.: smtp.gmail.com)' });
        if (!novo.usuario) return json(res, 400, { error: 'informe o usuário da conta de e-mail' });
        if (!novo.para.length) return json(res, 400, { error: 'informe pelo menos um endereço para receber os avisos' });
        cfg.email = novo;
      }
    }
    cfg = configLib.save(cfg);
    recorder.sync();
    go2rtc.sync();
    tunnel.sync();
    detector.sync();
    return json(res, 200, { ok: true, config: configLib.sanitize(cfg) });
  }

  if (parts[1] === 'cameras' && !parts[2] && method === 'POST') {
    const b = await readBody(req);
    const cam = configLib.normalizeCamera(b);
    if (!cam) return json(res, 400, { error: 'ip obrigatorio' });
    const idx = cfg.cameras.findIndex(c => c.id === cam.id);
    // se editando e senha veio vazia, mantem a antiga
    if (idx >= 0) { if (!cam.pass) cam.pass = cfg.cameras[idx].pass; cfg.cameras[idx] = cam; }
    else cfg.cameras.push(cam);
    cfg = configLib.save(cfg);
    recorder.sync();
    go2rtc.sync();
    detector.sync();
    sincronizarPrivacidade();
    controls.forget(cam.id); // IP/senha/modelo podem ter mudado
    return json(res, 200, { ok: true, id: cam.id });
  }
  if (parts[1] === 'cameras' && parts[2] && method === 'DELETE') {
    cfg.cameras = cfg.cameras.filter(c => c.id !== parts[2]);
    cfg = configLib.save(cfg);
    recorder.sync();
    go2rtc.sync();
    detector.sync();
    controls.forget(parts[2]);
    return json(res, 200, { ok: true });
  }

  // controles e snapshot: /api/cameras/:id/(snapshot|controls|ptz|light|volume|reboot)
  if (parts[1] === 'cameras' && parts[2] && parts[3]) {
    const id = parts[2];
    if ((parts[3] === 'snapshot' || parts[3] === 'hls') && emPrivacidade(cfg.cameras.find(c => c.id === id))) {
      return json(res, 423, { error: MSG_PRIVACIDADE, privacidade: true });
    }
    try {
      if (parts[3] === 'snapshot' && method === 'GET') {
        if (!cfg.cameras.some(c => c.id === id)) return json(res, 404, { error: 'camera inexistente' });
        return proxyHttp(req, res, `/api/frame.jpeg?src=${encodeURIComponent(streamName(id, query.stream === '1' ? 1 : 0))}`);
      }
      // HLS ao vivo (iPhone sem MSE): /api/cameras/:id/hls/stream.m3u8?stream=0|1 e os
      // playlists/segmentos relativos que o go2rtc devolve (hls/playlist.m3u8?id=..., segment.m4s?id=...&n=...)
      if (parts[3] === 'hls' && method === 'GET') {
        if (!cfg.cameras.some(c => c.id === id)) return json(res, 404, { error: 'camera inexistente' });
        const file = parts[parts.length - 1];
        if (file === 'stream.m3u8') {
          return proxyHttp(req, res, `/api/stream.m3u8?src=${encodeURIComponent(streamName(id, query.stream === '1' ? 1 : 0))}&mp4`);
        }
        const okId = /^[A-Za-z0-9]{1,32}$/.test(String(query.id || ''));
        const okN = query.n == null || /^\d{1,9}$/.test(String(query.n));
        if (!/^(playlist\.m3u8|segment\.(ts|m4s)|init\.mp4)$/.test(file) || !okId || !okN) return json(res, 400, { error: 'pedido HLS invalido' });
        return proxyHttp(req, res, `/api/hls/${file}?id=${query.id}` + (query.n != null ? `&n=${query.n}` : ''));
      }
      if (parts[3] === 'controls' && method === 'GET') return json(res, 200, await controls.info(id));
      if (parts[3] === 'ptz' && method === 'POST') { await controls.ptz(id, await readBody(req)); return json(res, 200, { ok: true }); }
      if (parts[3] === 'light' && method === 'POST') return json(res, 200, { ok: true, light: await controls.setLight(id, await readBody(req)) });
      if (parts[3] === 'volume' && method === 'POST') return json(res, 200, { ok: true, volume: await controls.setVolume(id, (await readBody(req)).volume) });
      if (parts[3] === 'reboot' && method === 'POST') { await controls.reboot(id); return json(res, 200, { ok: true }); }
      // As zonas sao desenhadas por cima da foto no painel e chegam em 0..1.
      if (parts[3] === 'zones' && method === 'POST') {
        const i = cfg.cameras.findIndex(c => c.id === id);
        if (i < 0) return json(res, 404, { error: 'camera inexistente' });
        cfg.cameras[i].zones = configLib.normalizeZones((await readBody(req)).zones);
        cfg = configLib.save(cfg);
        return json(res, 200, { ok: true, zones: cfg.cameras[i].zones });
      }
    } catch (e) {
      return json(res, e.status || 502, { error: e.message });
    }
  }

  if (parts[1] === 'sync' && parts[2] === 'start' && method === 'POST') {
    cfg.recordOnStart = true; cfg = configLib.save(cfg); recorder.start(); return json(res, 200, { ok: true, recording: true });
  }
  if (parts[1] === 'sync' && parts[2] === 'stop' && method === 'POST') {
    cfg.recordOnStart = false; cfg = configLib.save(cfg); recorder.stop(); return json(res, 200, { ok: true, recording: false });
  }

  if (parts[1] === 'cleanup' && method === 'POST') {
    const r = await storage.cleanup(cfg, log);
    await thumbs.prune(cfg);
    return json(res, 200, { ok: true, ...r });
  }

  if (parts[1] === 'recordings' && parts[2] && method === 'GET') {
    // /api/recordings/:id/thumb/:arquivo/:segundos -> um quadro JPEG para a barra
    // de tempo. Guardado em disco e imutavel: o navegador pode cachear de vez.
    if (parts[3] === 'thumb' && parts[4] && parts[5]) {
      let fp;
      try { fp = await thumbs.get(parts[2], parts[4], parts[5]); }
      catch (e) { res.writeHead(e.status || 500, { 'Retry-After': '2' }); return res.end(); }
      if (!fp) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end('sem quadro'); }
      return fs.readFile(fp, (err, data) => {
        if (err) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end('sem quadro'); }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': data.length,
          'Cache-Control': 'private, max-age=31536000, immutable' });
        res.end(data);
      });
    }
    // /api/recordings/:id/play/:arquivo/:inicio/(index.m3u8|segN.ts) -> HLS H.264.
    // O inicio vai no caminho para os .ts do playlist caírem na mesma sessao.
    if (parts[3] === 'play' && parts[4] && parts[5] && parts[6]) {
      const s = playback.ensure(parts[2], parts[4], parts[5]);
      if (!s) return json(res, 404, { error: 'gravacao inexistente' });
      const fp = playback.filePath(s, parts[6]);
      const isList = parts[6] === 'index.m3u8';
      // o primeiro playlist/segmento so aparece depois de ~4s de conversao
      const tryServe = (attempt) => fs.readFile(fp, (err, data) => {
        if (err) {
          if (attempt < 100) return setTimeout(() => tryServe(attempt + 1), 200);
          res.writeHead(404); return res.end('not ready');
        }
        res.writeHead(200, { 'Content-Type': isList ? 'application/vnd.apple.mpegurl' : 'video/mp2t', 'Cache-Control': 'no-cache' });
        res.end(data);
      });
      return tryServe(0);
    }
    if (parts[3] === 'download') {
      const file = path.basename(query.file || '');
      const cam = cfg.cameras.find(c => c.id === parts[2]);
      if (!cam || !file) { res.writeHead(404); return res.end('nope'); }
      const fp = path.join(cfg.outBase, cam.id, file);
      return fs.stat(fp, (err, st) => {
        if (err) { res.writeHead(404); return res.end('nope'); }
        res.writeHead(200, { 'Content-Type': 'video/x-matroska', 'Content-Length': st.size,
          'Content-Disposition': `attachment; filename="${file}"` });
        fs.createReadStream(fp).pipe(res);
      });
    }
    return json(res, 200, { items: storage.listRecordings(cfg, parts[2], 200) || [] });
  }

  // ---- eventos --------------------------------------------------------------
  if (parts[1] === 'events') {
    // foto do evento: imutavel, o navegador pode guardar de vez
    if (parts[2] && parts[3] === 'snap' && method === 'GET') {
      const fp = events.snapPath(parts[2]);
      if (!fp) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end('sem foto'); }
      return fs.readFile(fp, (err, data) => {
        if (err) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end('sem foto'); }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': data.length,
          'Cache-Control': 'private, max-age=31536000, immutable' });
        res.end(data);
      });
    }
    // clipe do alerta em MP4 (para compartilhar): gerado na hora, guardado uns dias
    if (parts[2] && parts[3] === 'clip' && method === 'GET') {
      const ev = events.porId(parts[2]);
      if (!ev || !ev.camId) return json(res, 404, { error: 'alerta sem camera ou antigo demais' });
      let c;
      try { c = await clipes.obter(ev); }
      catch (e) { return json(res, e.status || 500, { error: e.message }); }
      return fs.stat(c.arquivo, (err, st) => {
        if (err) return json(res, 404, { error: 'clipe sumiu' });
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': st.size, 'Cache-Control': 'private, no-cache',
          'Content-Disposition': `attachment; filename="${c.nome.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(c.nome)}` });
        fs.createReadStream(c.arquivo).pipe(res);
      });
    }
    if (parts[2] === 'seen' && method === 'POST') {
      const quem = (sessaoDe(req) || {}).email;
      events.markSeen((await readBody(req)).ids || [], quem);
      return json(res, 200, { ok: true, naoVistos: events.unseen(quem) });
    }
    if (!parts[2] && method === 'GET') {
      return json(res, 200, {
        items: events.list({ since: query.since, limit: query.limit, camId: query.cam, type: query.type,
          quem: (sessaoDe(req) || {}).email, tudo: query.tudo === '1' }),
        naoVistos: events.unseen((sessaoDe(req) || {}).email), agora: Date.now()
      });
    }
  }

  // ---- deteccao -------------------------------------------------------------
  if (parts[1] === 'detect' && parts[2] === 'probe' && parts[3] && method === 'GET') {
    try { return json(res, 200, await detector.probe(parts[3])); }
    catch (e) { return json(res, e.status || 502, { error: e.message }); }
  }
  // "analisar agora": o botao de teste do painel. Devolve as pessoas achadas com
  // as caixas, para dar para conferir a zona sem esperar alguem passar.
  if (parts[1] === 'detect' && parts[2] === 'test' && parts[3] && method === 'POST') {
    const r = await detector.analisarAgora(parts[3]);
    if (!r) return json(res, 502, { error: 'nao consegui analisar (camera fora do ar ou modelo faltando)', modelo: yolo.status() });
    return json(res, 200, { pessoas: r.pessoas, ignorado: !!r.ignorado, modelo: yolo.status() });
  }

  // ---- assistente de camera -------------------------------------------------
  // Acha o que parece camera na rede. Leva ~4 s (espera as respostas de broadcast).
  if (parts[1] === 'discover' && !parts[2] && method === 'GET') {
    const vizinhos = [...presence.dispositivos.values()].map(d => ({ ip: d.ip, mac: d.mac }));
    return json(res, 200, { itens: await discover.buscar(cfg, vizinhos) });
  }
  // Testa usuario/senha e devolve a foto da camera se der certo.
  if (parts[1] === 'discover' && parts[2] === 'test' && method === 'POST') {
    return json(res, 200, await discover.testar(cfg, await readBody(req)));
  }

  // ---- presenca -------------------------------------------------------------
  if (parts[1] === 'presence' && !parts[2] && method === 'GET') {
    return json(res, 200, presence.state(query.view !== '1'));
  }
  if (parts[1] === 'presence' && parts[2] === 'scan' && method === 'POST') {
    await presence.scan();
    return json(res, 200, presence.state(query.view !== '1'));
  }
  // "este e o meu celular": descobre o MAC de quem esta pedindo. So funciona da
  // propria rede de casa -- pelo tunel o que chega e o IP publico, que nao diz
  // nada sobre qual aparelho e.
  if (parts[1] === 'presence' && parts[2] === 'meu-aparelho' && method === 'POST') {
    const peer = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    if (req.headers['cf-connecting-ip']) {
      return json(res, 400, { error: 'este pedido veio pela internet. Conecte o celular no Wi-Fi de casa e abra o painel local (http://IP-DO-PC:8080) para eu enxergar o aparelho.' });
    }
    if (/^(::1|127\.)/.test(peer)) {
      return json(res, 400, { error: 'este é o próprio PC, não um celular. Abra este painel no celular, pelo Wi-Fi de casa.' });
    }
    const mac = await presence.macDoIp(peer);
    if (!mac) return json(res, 404, { error: `não achei o MAC de ${peer} na tabela ARP. Tente de novo em alguns segundos.`, ip: peer });
    const b = await readBody(req);
    let pessoa = null;
    if (b.personId) {
      const lista = (cfg.people || []).slice();
      const i = lista.findIndex(x => x.id === b.personId);
      if (i < 0) return json(res, 404, { error: 'morador inexistente', mac, ip: peer });
      if (!lista[i].macs.includes(mac)) lista[i] = Object.assign({}, lista[i], { macs: [...lista[i].macs, mac] });
      cfg.people = lista;
      cfg = configLib.save(cfg);
      pessoa = cfg.people.find(x => x.id === b.personId);
    }
    return json(res, 200, { ok: true, mac, ip: peer, pessoa, presence: presence.state() });
  }

  // ---- moradores ------------------------------------------------------------
  if (parts[1] === 'people' && !parts[2] && method === 'POST') {
    const b = await readBody(req);
    const pessoa = configLib.normalizePeople([b])[0];
    if (!pessoa) return json(res, 400, { error: 'nome obrigatorio' });
    const lista = (cfg.people || []).slice();
    const i = lista.findIndex(x => x.id === pessoa.id);
    if (i >= 0) lista[i] = pessoa; else lista.push(pessoa);
    cfg.people = lista;
    cfg = configLib.save(cfg);
    sincronizarPrivacidade();
    return json(res, 200, { ok: true, id: pessoa.id, presence: presence.state() });
  }
  if (parts[1] === 'people' && parts[2] && method === 'DELETE') {
    cfg.people = (cfg.people || []).filter(x => x.id !== parts[2]);
    cfg = configLib.save(cfg);
    sincronizarPrivacidade();
    return json(res, 200, { ok: true, presence: presence.state() });
  }

  // ---- IA: testar a chave com a foto do ultimo alerta de pessoa ---------------
  if (parts[1] === 'ia' && parts[2] === 'testar' && method === 'POST') {
    if (!ia.ligada()) return json(res, 400, { error: 'ligue a descrição e cole a chave antes de testar' });
    const ultimo = events.recent.slice().reverse().find(e => e.type === 'person' && e.snap && events.snapPath(e.snap));
    if (!ultimo) return json(res, 404, { error: 'ainda não há alerta de pessoa com foto para testar' });
    const descricao = await ia.descreverArquivo(events.snapPath(ultimo.snap));
    if (!descricao) return json(res, 502, { error: ia.status().erro || 'a IA não respondeu' });
    return json(res, 200, { descricao, alerta: ultimo.text, snap: ultimo.snap });
  }

  // ---- Telegram: achar a conversa e mandar um teste ----------------------------
  if (parts[1] === 'telegram' && parts[2] === 'conversas' && method === 'GET') {
    try {
      const bot = await telegram.bot();
      return json(res, 200, { bot, conversas: await telegram.conversas() });
    } catch (e) { return json(res, 502, { error: e.message }); }
  }
  if (parts[1] === 'telegram' && parts[2] === 'testar' && method === 'POST') {
    if (!telegram.ligado()) return json(res, 400, { error: 'salve o token e escolha a conversa antes de testar' });
    const r = await telegram.enviar({ titulo: 'NVR de casa', corpo: 'Se você leu isto, os avisos pelo Telegram estão funcionando.' });
    return r.enviado ? json(res, 200, { ok: true }) : json(res, 502, { error: r.erro || 'o Telegram não aceitou a mensagem' });
  }

  // ---- e-mail: mandar um teste ------------------------------------------------
  if (parts[1] === 'email' && parts[2] === 'testar' && method === 'POST') {
    if (!email.ligado()) return json(res, 400, { error: 'salve a conta de e-mail antes de testar' });
    const r = await email.enviar({ titulo: 'NVR de casa: teste', corpo: 'Se você leu isto, os avisos por e-mail estão funcionando.' }, { ignorarTeto: true });
    return r.enviado ? json(res, 200, { ok: true }) : json(res, 502, { error: r.erro || 'o servidor de e-mail não aceitou a mensagem' });
  }

  // ---- avisos no celular ----------------------------------------------------
  if (parts[1] === 'push' && parts[2] === 'key' && method === 'GET') {
    return json(res, 200, { chavePublica: push.chavePublica() });
  }
  if (parts[1] === 'push' && parts[2] === 'subscribe' && method === 'POST') {
    const b = await readBody(req);
    try { return json(res, 200, Object.assign({ ok: true }, push.inscrever(b.subscription, b.apelido))); }
    catch (e) { return json(res, 400, { error: e.message }); }
  }
  if (parts[1] === 'push' && parts[2] === 'unsubscribe' && method === 'POST') {
    const b = await readBody(req);
    return json(res, 200, Object.assign({ ok: true }, push.desinscrever(b.endpoint)));
  }
  if (parts[1] === 'push' && parts[2] === 'test' && method === 'POST') {
    const r = await push.enviar({ titulo: 'NVR de casa', corpo: 'Se voce leu isto, os avisos estao funcionando.',
      tipo: 'note', t: Date.now() });
    return json(res, 200, Object.assign({ ok: true }, r));
  }

  return json(res, 404, { error: 'rota inexistente' });
}

// ---- servidor ---------------------------------------------------------------
const server = http.createServer((req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = decodeURIComponent(parsed.pathname);
  if (pathname.startsWith('/api/')) {
    let parts = pathname.slice(1).split('/'); // ['api', ...]
    const cors = applyCors(req, res);
    if (req.method === 'OPTIONS') {
      if (!cors) { res.writeHead(403); return res.end(); }
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST, DELETE', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' });
      return res.end();
    }
    // /api/t/<token>/<rota de midia> -> autentica pelo token e segue como /api/<rota>
    if (parts[1] === 't') {
      const rest = ['api', ...parts.slice(3)];
      const papel = mediaTokenValid(parts[2]);
      if (req.method !== 'GET' || !papel || !isMediaRoute(rest) || !pode({ papel }, rest, 'GET')) { res.writeHead(403); return res.end('forbidden'); }
      req.mediaAuthed = true;
      req.mediaPapel = papel;
      parts = rest;
    }
    handleApi(req, res, parts, parsed.query).catch(e => { log('err', e.message); json(res, 500, { error: e.message }); });
    return;
  }
  // estaticos
  // Rotas de tela (/, /gravacoes...) sao todas o index; arquivo so da lista.
  const file = pathname === '/' || !path.extname(pathname) ? '/index.html' : pathname;
  if (!ESTATICOS.test(file)) { res.writeHead(404); return res.end('not found'); }
  serveStatic(res, path.join(PAINEL, file), parsed.query && parsed.query.v != null);
});

// WebSocket: /api/cameras/:id/live?stream=0|1 (MSE/WebRTC do go2rtc) e
// /api/cameras/:id/talk (microfone: PCM 16 bits 8 kHz mono do navegador -> camera).
server.on('upgrade', (req, socket, head) => {
  // resposta HTTP completa: sem Content-Length o cloudflared troca a recusa por 502
  const reject = (status) => socket.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
  const sessaoWs = sessaoDe(req);
  if (!sessaoWs || !originAllowed(req)) return reject('403 Forbidden');
  const parsed = url.parse(req.url, true);
  const parts = decodeURIComponent(parsed.pathname).slice(1).split('/');
  const cam = parts[0] === 'api' && parts[1] === 'cameras' && cfg.cameras.find(c => c.id === parts[2]);
  if (!cam) return reject('404 Not Found');

  if (parts[3] === 'live') {
    if (emPrivacidade(cam)) return reject('423 Locked');
    const stream = parsed.query.stream === '1' ? 1 : 0;
    if (!socketsAoVivo.has(cam.id)) socketsAoVivo.set(cam.id, new Set());
    socketsAoVivo.get(cam.id).add(socket);
    socket.on('close', () => socketsAoVivo.get(cam.id).delete(socket));
    return proxyUpgrade(req, socket, head, `/api/ws?src=${encodeURIComponent(streamName(cam.id, stream))}`);
  }
  if (parts[3] === 'talk') {
    // falar pelo alto-falante da casa e coisa de quem mora nela
    if (sessaoWs.papel === 'convidado') return reject('403 Forbidden');
    const ws = wsLib.accept(req, socket);
    if (!ws) return;
    let talk = null, closed = false;
    controls.openTalk(cam.id).then((t) => {
      if (closed) return t.close();
      talk = t;
      log('talk', `conversa aberta ${cam.id}`);
      ws.send(JSON.stringify({ type: 'ready' }));
    }).catch((e) => {
      ws.send(JSON.stringify({ type: 'error', error: e.message }));
      ws.close();
    });
    ws.on('message', (data, binary) => { if (binary && talk) talk.send(data); });
    ws.on('close', () => {
      closed = true;
      if (talk) { talk.close(); log('talk', `conversa encerrada ${cam.id}`); }
    });
    return;
  }
  reject('404 Not Found');
});

server.listen(cfg.port, () => {
  // sem a pasta do painel o gravador grava igual, mas a tela vira 404: diz onde procurou
  if (fs.existsSync(path.join(PAINEL, 'index.html'))) log('web', `painel servido de ${PAINEL}`);
  else log('err', `pasta do painel nao encontrada (${PAINEL}): copie a pasta painel/ para o lado de web/`);
  log('http', `painel em http://localhost:${cfg.port}  (grava em ${cfg.outBase})`);
});

function shutdown() {
  log('http', 'encerrando...');
  recorder.stop(); saude.stop(); live.stopAll(); go2rtc.stop(); controls.closeAll(); playback.stopAll(); thumbs.stopAll(); tunnel.stop();
  detector.stop(); presence.stop();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
