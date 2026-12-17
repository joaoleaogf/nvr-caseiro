'use strict';
// Carrega/salva a configuracao do NVR (nvr.config.json).
// Contem SENHAS das cameras -> nao versionar (esta no .gitignore).
const fs = require('fs');
const path = require('path');
const regras = require('./regras');
const telegram = require('./telegram');
const email = require('./email');

const CONFIG_PATH = (() => {
  if (process.env.NVR_CONFIG) return process.env.NVR_CONFIG;
  const windowsConfig = path.join('C:\\', 'CameraGravacoes', 'nvr.config.json');
  if (fs.existsSync(windowsConfig)) return windowsConfig;
  return path.join(__dirname, '..', 'nvr.config.json');
})();

const DEFAULTS = {
  outBase: 'C:\\CameraGravacoes',
  ffmpeg: 'C:\\CameraGravacoes\\bin\\ffmpeg.exe',
  ffprobe: 'C:\\CameraGravacoes\\bin\\ffprobe.exe',
  go2rtc: 'C:\\CameraGravacoes\\bin\\go2rtc.exe',
  liveHardware: 'cuda',  // aceleracao do H.264 ao vivo no go2rtc ('' = CPU)
  cloudflared: 'C:\\CameraGravacoes\\bin\\cloudflared.exe',
  tunnelConfig: 'C:\\CameraGravacoes\\cloudflared\\config.yml', // tunel so sobe se existir
  allowedOrigins: [],    // origens extras aceitas em WebSocket (ex.: o painel na Vercel)
  retentionDays: 7,
  minFreeGB: 15,         // abaixo disto a retencao apaga as gravacoes mais antigas
  thumbCacheMB: 512,     // teto do cache de miniaturas das gravacoes
  segmentSeconds: 3600,
  port: 8080,
  password: '',          // vazio = sem login
  recordOnStart: true,   // comecar a gravar assim que o servidor sobe

  // --- alertas -------------------------------------------------------------
  eventRetentionDays: 30,  // eventos sao minusculos: duram mais que o video
  yoloModel: 'C:\\CameraGravacoes\\bin\\yolo11n.onnx',
  detectMinScore: 0.45,    // confianca minima para contar como pessoa
  detectCooldownMs: 4000,  // intervalo minimo entre duas analises da mesma camera
  detectIntervalSec: 3,    // de quanto em quanto tempo um quadro vai ao YOLO
  // O que o modelo procura alem de pessoa: 'veiculo' e/ou 'animal'. Nao custa
  // processador a mais (e a mesma passada); so gera mais registros.
  detectClasses: [],
  // Regras da casa: para onde vai cada alerta (ver lib/regras.js). Vazio =
  // tudo segue os interruptores de Avisos e as opcoes de cada camera.
  regras: [],
  // Triagem: o que, dentre o que foi detectado, merece virar alerta. O resto
  // continua gravado e aparece so na auditoria do painel (ver lib/triagem.js).
  triagem: { ligada: true, minScore: 0.75, minAltura: 0.12, minSegundos: 0, maxPorHora: 12 },
  presenceIntervalSec: 60, // de quanto em quanto tempo varrer a rede
  presenceSubnet: '',      // vazio = descobre pela placa de rede
  people: [],              // { id, name, macs: [] } -- quem mora na casa
  notify: {                // o que vira aviso no celular
    person: true, arrival: true, departure: false, tamper: true,
    offline: true,         // camera sem sinal por 5 min (e quando volta)
    disco: true,           // disco perto do minimo (no maximo 1 por dia)
    portao: true,          // portao esquecido aberto
    resumo: true, resumoHora: '22:00',  // resumo do dia
    quiet: null,           // { from: '23:00', to: '07:00' } -- nao cala pessoa/sabotagem
    contato: ''            // mailto: exigido pelo VAPID
  },
  vapid: null,             // chaves do Web Push, criadas sozinhas no primeiro uso
  hubUrl: 'https://cameras.exemplo.com.br',  // o unico hub em que este gravador confia
  hub: null,               // { casa, casaNome, por, em, jwks } depois de vincular
  ia: { ligado: false, chave: '' },  // descricao do alerta por IA (so a foto sai de casa);
                                     // a chave diz o provedor: AIza... Google, sk-ant-... Anthropic
  telegram: { token: '', chatId: '' },  // bot que avisa por Telegram (so por regra; ver lib/telegram.js)
  email: null,             // conta SMTP que avisa por e-mail (so por regra; ver lib/email.js)

  cameras: []            // { id, name, ip, model, user, pass, recordStream, liveStream,
                         //   invertPan, invertTilt, detect, detectStream, zones }
};

function load() {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[config] erro ao ler:', e.message);
  }
  const cfg = Object.assign({}, DEFAULTS, raw);
  cfg.cameras = (raw.cameras || []).map(normalizeCamera).filter(Boolean);
  cfg.people = normalizePeople(raw.people);
  cfg.notify = Object.assign({}, DEFAULTS.notify, raw.notify || {});
  cfg.triagem = normalizeTriagem(raw.triagem);
  cfg.detectClasses = normalizeClasses(raw.detectClasses);
  cfg.regras = regras.normalizar(raw.regras);
  cfg.telegram = telegram.normalizar(raw.telegram);
  cfg.email = email.normalizar(raw.email);
  return cfg;
}

function save(cfg) {
  const clean = Object.assign({}, DEFAULTS, cfg);
  clean.cameras = (cfg.cameras || []).map(normalizeCamera).filter(Boolean);
  clean.people = normalizePeople(cfg.people);
  clean.triagem = normalizeTriagem(cfg.triagem);
  clean.detectClasses = normalizeClasses(cfg.detectClasses);
  clean.regras = regras.normalizar(cfg.regras);
  clean.telegram = telegram.normalizar(cfg.telegram);
  clean.email = email.normalizar(cfg.email);
  const tmp = CONFIG_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(clean, null, 2));
  fs.renameSync(tmp, CONFIG_PATH);
  return clean;
}

// Pessoa nao entra na lista: e sempre detectada.
function normalizeClasses(v) {
  return ['veiculo', 'animal'].filter(g => Array.isArray(v) && v.includes(g));
}

function slug(s) {
  return String(s || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'cam';
}

function normalizeCamera(c) {
  if (!c || !c.ip) return null;
  return {
    id: c.id || slug(c.name || c.ip),
    // trim: um espaco sobrando no nome vaza para o chip, para a trilha de
    // cameras e para o texto do alerta ("2 pessoas · Cozinha ")
    name: String(c.name || c.ip).trim() || String(c.ip).trim(),
    ip: String(c.ip).trim(),
    // O MAC reencontra a camera quando o roteador troca o IP dela (queda de
    // luz, DHCP). Aprendido sozinho da tabela ARP -- ver discover.reconciliar.
    mac: c.mac ? String(c.mac).toLowerCase().replace(/[^0-9a-f]/g, '').replace(/(.{2})(?=.)/g, '$1:') : null,
    model: MODELS[c.model] ? c.model : 'xiongmai',
    user: c.user || '',
    pass: c.pass || '',
    recordStream: c.recordStream != null ? Number(c.recordStream) : 1,
    liveStream: c.liveStream != null ? Number(c.liveStream) : 1,
    // Sentido do D-pad. O padrao vem do modelo; da para corrigir camera a camera
    // (montagem de cabeca para baixo, imagem espelhada, firmware trocado...).
    invertPan: c.invertPan != null ? !!c.invertPan : ptzInvertOf(c).pan,
    invertTilt: c.invertTilt != null ? !!c.invertTilt : ptzInvertOf(c).tilt,
    // Deteccao: 'auto' usa o alarme da propria camera quando ela fala DVRIP e
    // cai para o olho no video (scdet) quando nao fala.
    detect: ['auto', 'alarm', 'motion', 'off'].includes(c.detect) ? c.detect : 'auto',
    detectStream: c.detectStream != null ? Number(c.detectStream) : 1,
    motionThreshold: c.motionThreshold != null ? Number(c.motionThreshold) : null,
    // Registrar e avisar sao coisas diferentes. Numa camera interna (cozinha,
    // sala) a pessoa entra e sai do quadro o dia todo: o evento vale para a
    // linha do tempo, mas tocar o celular a cada ida ao fogao, nao.
    notify: c.notify != null ? !!c.notify : true,
    // Quando avisar (se notify). 'empty' = so com a casa vazia: a camera da
    // cozinha vira camera de seguranca quando todo mundo sai, e fica quieta
    // enquanto tem morador indo ao fogao. Quem esta em casa vem do Wi-Fi.
    notifyWhen: c.notifyWhen === 'empty' ? 'empty' : 'always',
    // Privacidade: com morador em casa a camera fica desligada de verdade (nao
    // grava, nao detecta, nao mostra ao vivo). Para camera de dentro numa casa
    // dividida: ninguem e filmado indo a cozinha; com a casa vazia, ela vigia.
    privacy: !!c.privacy,
    zones: normalizeZones(c.zones)
  };
}

// Zonas: poligonos em coordenadas 0..1 (nao dependem da resolucao do stream).
// Sem zona, a camera inteira conta; com zonas, so quem pisa dentro delas gera
// alerta -- e assim que a rua e o quintal do vizinho param de acordar a casa.
function normalizeZones(zones) {
  if (!Array.isArray(zones)) return [];
  return zones.map((z, i) => {
    const points = (Array.isArray(z && z.points) ? z.points : [])
      .map(pt => Array.isArray(pt) ? [Number(pt[0]), Number(pt[1])] : null)
      .filter(pt => pt && pt.every(n => Number.isFinite(n) && n >= 0 && n <= 1));
    if (points.length < 3) return null;
    return { id: z.id || `z${i + 1}`, name: String(z.name || `zona ${i + 1}`).slice(0, 40), points };
  }).filter(Boolean).slice(0, 8);
}

// Triagem: numeros fora de faixa (ou texto no lugar de numero, vindo de um
// formulario) nao podem calar o painel nem entupir de alerta -- cada um cai no
// padrao e e preso nos limites.
function normalizeTriagem(t) {
  const p = DEFAULTS.triagem;
  const num = (v, padrao, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : padrao;
  };
  t = t && typeof t === 'object' ? t : {};
  return {
    ligada: t.ligada != null ? !!t.ligada : p.ligada,
    minScore: num(t.minScore, p.minScore, 0, 0.99),
    minAltura: num(t.minAltura, p.minAltura, 0, 0.9),
    minSegundos: num(t.minSegundos, p.minSegundos, 0, 300),
    maxPorHora: num(t.maxPorHora, p.maxPorHora, 0, 500)
  };
}

// Moradores. O MAC e o identificador: e o que o celular deixa na rede, e o
// unico jeito barato e confiavel de saber quem esta em casa sem filmar ninguem.
function normalizePeople(people) {
  if (!Array.isArray(people)) return [];
  return people.map((p, i) => {
    if (!p || !p.name) return null;
    const macs = (Array.isArray(p.macs) ? p.macs : [])
      .map(m => String(m || '').toLowerCase().replace(/[^0-9a-f]/g, ''))
      .filter(m => m.length === 12)
      .map(m => m.replace(/(.{2})(?=.)/g, '$1:'));
    const nome = String(p.name).trim().slice(0, 40);
    if (!nome) return null;
    return { id: p.id || slug(nome) || `p${i + 1}`, name: nome, macs };
  }).filter(Boolean).slice(0, 20);
}

// So o que o painel de ver usa: as cameras (sem usuario nem senha) e os poucos
// numeros que ele mostra.
function sanitizeEnxuto(cfg) {
  return {
    password: !!cfg.password,
    retentionDays: cfg.retentionDays,
    minFreeGB: cfg.minFreeGB,
    segmentSeconds: cfg.segmentSeconds,
    vapid: cfg.vapid && cfg.vapid.publicKey ? { publicKey: cfg.vapid.publicKey } : null,
    cameras: (cfg.cameras || []).map(c => ({
      id: c.id, name: c.name, model: c.model,
      recordStream: c.recordStream, liveStream: c.liveStream,
      invertPan: c.invertPan, invertTilt: c.invertTilt,
      detect: c.detect, notify: c.notify, notifyWhen: c.notifyWhen, privacy: c.privacy, zones: (c.zones || []).length
    }))
  };
}

// Sentido padrao do modelo (MODELS fica abaixo; so e lido em tempo de execucao).
function ptzInvertOf(c) {
  const m = MODELS[c && c.model] || MODELS.xiongmai;
  return m.ptzInvert || { pan: false, tilt: false };
}

// Sem isto o ffmpeg fica pendurado para sempre quando a conexao RTSP morre sem
// FIN (PC suspenso, Wi-Fi da camera caindo): o socket nunca da erro e nada e
// gravado. Com o timeout ele sai com erro e o supervisor sobe outro.
const RTSP_TIMEOUT = ['-timeout', '20000000']; // 20 s de I/O parado

// Expressao do bsf setts: se o timestamp veio vazio, herda o do pacote seguinte (-1).
const fillTs = (ts, prevOut) =>
  `if(eq(${ts}\\,NOPTS)\\,if(eq(NEXT_PTS\\,NOPTS)\\,${prevOut}+1\\,NEXT_PTS-1)\\,${ts})`;

// Cada modelo sabe montar sua URL RTSP e quais opcoes extras o ffmpeg precisa.
// stream: 0 = HD (principal), 1 = SD (sub).
const MODELS = {
  // Xiongmai/XMeye/iCSee
  xiongmai: {
    input: ['-rtsp_transport', 'tcp', ...RTSP_TIMEOUT],
    recordVideo: [],
    // O D-pad destas cameras responde ao contrario (cima desce, esquerda vai para
    // a direita): o painel manda o comando oposto.
    ptzInvert: { pan: true, tilt: true },
    url: (cam, s, u, p) => `rtsp://${u}:${p}@${cam.ip}:554/user=${cam.user}` +
      `_password=${cam.pass}_channel=1_stream=${s}.sdp?real_stream`
  },
  // Yoosee: usuario admin + senha do "NVR" definida no app. So aceita RTSP via UDP.
  yoosee: {
    input: ['-rtsp_transport', 'udp', '-buffer_size', '4194304', ...RTSP_TIMEOUT],
    ptzInvert: { pan: false, tilt: false },
    // Em UDP o pacote do quadro-chave chega sem timestamp e o muxer MKV aborta
    // ("Can't write packet with unknown timestamp"). Descartar perderia o
    // quadro-chave, entao o timestamp e preenchido a partir do pacote seguinte.
    recordVideo: ['-bsf:v',
      `setts=pts=${fillTs('PTS', 'PREV_OUTPTS')}:dts=if(eq(DTS\\,NOPTS)\\,${fillTs('PTS', 'PREV_OUTDTS')}\\,DTS)`],
    url: (cam, s, u, p) => `rtsp://${u}:${p}@${cam.ip}:554/onvif${s === 0 ? 1 : 2}`
  }
};
const modelOf = cam => MODELS[cam.model] || MODELS.xiongmai;

function rtspUrl(cam, stream) {
  const s = Number(stream != null ? stream : cam.recordStream);
  return modelOf(cam).url(cam, s, encodeURIComponent(cam.user), encodeURIComponent(cam.pass));
}

// Opcoes de entrada (antes do -i) e de copia do video na gravacao.
function rtspInputArgs(cam) { return modelOf(cam).input.slice(); }
function recordVideoArgs(cam) { return modelOf(cam).recordVideo.slice(); }

// Versao sem senhas, segura para enviar ao navegador.
//
// `completo` e para a aba Ajustes (so o dono), que configura o NVR e precisa dos caminhos.
// De fora (pelo tunel) vai so o que a tela de ver precisa: caminhos do disco,
// binarios, config do tunel e -- principalmente -- os MACs dos moradores nao
// tem o que fazer atravessando a internet a cada 30 segundos.
function sanitize(cfg, completo = true) {
  if (!completo) return sanitizeEnxuto(cfg);
  const out = JSON.parse(JSON.stringify(cfg));
  out.password = cfg.password ? true : false;
  out.cameras = out.cameras.map(c => ({
    id: c.id, name: c.name, ip: c.ip, mac: c.mac, model: c.model, user: c.user,
    hasPass: !!c.pass, recordStream: c.recordStream, liveStream: c.liveStream,
    invertPan: c.invertPan, invertTilt: c.invertTilt,
    detect: c.detect, detectStream: c.detectStream,
    motionThreshold: c.motionThreshold, notify: c.notify, notifyWhen: c.notifyWhen, privacy: c.privacy, zones: c.zones || []
  }));
  // a chave da IA nunca sai daqui: o painel so precisa saber se existe
  out.ia = { ligado: !!(cfg.ia && cfg.ia.ligado), temChave: !!(cfg.ia && cfg.ia.chave) };
  // o token do bot tambem fica: o painel so mostra se existe e qual a conversa
  out.telegram = { temToken: !!(cfg.telegram && cfg.telegram.token), chatId: (cfg.telegram && cfg.telegram.chatId) || '' };
  // da conta de e-mail vai tudo menos a senha
  { const e = email.normalizar(cfg.email);
    out.email = { host: e.host, porta: e.porta, seguranca: e.seguranca, usuario: e.usuario, de: e.de, para: e.para, temSenha: !!e.senha }; }
  // a chave privada do push nao tem o que fazer no navegador; a publica sim
  out.vapid = cfg.vapid && cfg.vapid.publicKey ? { publicKey: cfg.vapid.publicKey } : null;
  return out;
}

module.exports = { load, save, slug, normalizeCamera, normalizeZones, normalizePeople, normalizeClasses, normalizeTriagem, rtspUrl, rtspInputArgs, recordVideoArgs, sanitize, CONFIG_PATH, DEFAULTS };
