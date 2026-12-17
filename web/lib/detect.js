'use strict';
// Deteccao de pessoas (e de veiculos e animais, se ligados): junta o gatilho
// barato com a confirmacao cara.
//
//   gatilho                        confirmacao              evento
//   -------                        -----------              ------
//   alarme DVRIP da camera    ->   YOLO conta pessoas   ->   "2 pessoas no portao"
//   (ou scdet, se nao houver)      e olha em que zona        + foto com a caixa
//
// A ordem importa por dinheiro e por CPU: o alarme da camera custa zero (ela ja
// faz isso sozinha, e o firmware Xiongmai ate separa "humanoide" de "mexeu"),
// e o YOLO so roda nos poucos quadros em que alguma coisa aconteceu. Rodar o
// YOLO continuamente daria o mesmo resultado gastando um nucleo por camera.
const { spawn } = require('child_process');
const { DvripClient } = require('./dvrip');
const { rtspUrl, rtspInputArgs } = require('./config');
const { streamName, frame } = require('./go2rtc');
const Parados = require('./parados');

const RECONECTA_MS = 5000, RECONECTA_MAX_MS = 60000;
const ANALISES_SIMULTANEAS = 2;
const DESENHA_MS = 8000;

// Alarmes que valem uma olhada. O firmware varia bastante de versao para versao,
// entao a lista e generosa: o YOLO filtra depois.
const ALARME_PESSOA = /human|face|pea|tripwire|linecross|perimeter|motion|video ?motion/i;
const ALARME_SABOTAGEM = /blind|loss/i;
const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

// Ponto dentro do poligono (lancamento de raio). Zonas vem em 0..1, entao nao
// dependem da resolucao do stream.
function dentro(px, py, pontos) {
  let sim = false;
  for (let i = 0, j = pontos.length - 1; i < pontos.length; j = i++) {
    const [xi, yi] = pontos[i], [xj, yj] = pontos[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) sim = !sim;
  }
  return sim;
}

class Detector {
  constructor(getConfig, log, events, yolo) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.events = events;
    this.yolo = yolo;
    this.running = false;
    this.cams = new Map();   // camId -> estado
    this.analisando = 0;
    this.fila = [];
    this.ativa = () => true;   // privacidade: quem decide se a camera pode olhar agora
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.log('detect', 'deteccao iniciada');
    this.sync();
  }

  stop() {
    this.running = false;
    for (const [, st] of this.cams) this._desligar(st);
    this.cams.clear();
    this.fila.length = 0;
  }

  // Liga/desliga os gatilhos conforme a configuracao das cameras.
  sync() {
    if (!this.running) return;
    const cfg = this.getConfig();
    const querem = new Set();
    for (const cam of cfg.cameras) {
      const modo = this.ativa(cam) ? this._modo(cam) : 'off';
      if (modo === 'off') continue;
      querem.add(cam.id);
      const st = this.cams.get(cam.id);
      if (st && st.modoDesejado === modo && st.chave === `${cam.ip}|${cam.user}|${cam.pass}`) continue;
      if (st) this._desligar(st);
      this._ligar(cam, modo);
    }
    for (const [id, st] of this.cams) {
      if (!querem.has(id)) { this._desligar(st); this.cams.delete(id); }
    }
  }

  // 'auto' = usa o alarme da camera quando ela fala DVRIP, senao olha o video.
  // 'auto' = olhar os quadros, em qualquer modelo. O alarme do firmware ficou
  // como opcao explicita: medido em 18/09/2026, as Xiongmai X3-WQ-B com
  // detecao humanoide ligada NAO empurraram nada em 4 min com gente passando
  // (conferido rodando o YOLO na gravacao do mesmo intervalo). Um gatilho que
  // falha calado e pior que um que custa um pouco de CPU.
  _modo(cam) {
    const m = cam.detect || 'auto';
    if (m === 'off' || m === 'alarm' || m === 'motion') return m;
    return 'motion';
  }

  _ligar(cam, modo) {
    const st = {
      id: cam.id, modo, modoDesejado: modo, chave: `${cam.ip}|${cam.user}|${cam.pass}`,
      cliente: null, proc: null, timer: null, falhas: 0,
      conectado: false, ultimo: 0, ultimaAnalise: 0, erro: null,
      firmware: null, ultimaAmostra: 0, analisando: false,
      parados: new Parados()   // veiculos/animais que ja estavam no quadro
    };
    this.cams.set(cam.id, st);
    if (modo === 'alarm') this._alarme(cam, st); else this._movimento(cam, st);
  }

  _desligar(st) {
    if (st.timer) clearTimeout(st.timer);
    if (st.cliente) { try { st.cliente.unguard(); st.cliente.close(); } catch (_) {} }
    if (st.proc) { try { st.proc.kill('SIGKILL'); } catch (_) {} }
    st.cliente = null; st.proc = null; st.timer = null; st.conectado = false;
  }

  _reagendar(cam, st, motivo) {
    if (!this.running || this.cams.get(cam.id) !== st) return;
    st.conectado = false;
    st.falhas++;
    const espera = Math.min(RECONECTA_MAX_MS, RECONECTA_MS * Math.pow(2, Math.min(st.falhas, 4)));
    st.erro = motivo;
    st.timer = setTimeout(() => {
      if (!this.running || this.cams.get(cam.id) !== st) return;
      const atual = this.getConfig().cameras.find(c => c.id === cam.id);
      if (!atual) return;
      if (st.modo === 'alarm') this._alarme(atual, st); else this._movimento(atual, st);
    }, espera);
    if (st.timer.unref) st.timer.unref();
  }

  // --- gatilho 1: a camera avisa (DVRIP) -----------------------------------
  // Conexao propria, separada da dos controles: esta precisa ficar de pe sozinha
  // e voltar quando cair, enquanto a dos controles so existe quando alguem clica.
  _alarme(cam, st) {
    const cliente = new DvripClient(cam);
    st.cliente = cliente;
    cliente.on('error', () => {});
    cliente.on('close', () => {
      if (st.cliente !== cliente) return;
      st.cliente = null;
      this._reagendar(cam, st, 'conexao de alarme caiu');
    });
    cliente.on('alarm', (a) => {
      if (a.status && a.status !== 'Start') return;
      if (ALARME_SABOTAGEM.test(a.event)) {
        this.events.add({ type: 'tamper', camId: cam.id, text: `${cam.name}: camera sem imagem (${a.event})` });
        return;
      }
      if (!ALARME_PESSOA.test(a.event)) return;
      st.ultimo = Date.now();
      this._agendarAnalise(cam.id, a.event);
    });
    cliente.connect()
      .then(() => cliente.guard())
      .then(async () => {
        if (st.cliente !== cliente) return;
        st.conectado = true; st.falhas = 0; st.erro = null;
        // Conectar nao basta: se a deteccao estiver desligada no firmware, a
        // camera nunca empurra alarme e o painel ficaria verde para sempre
        // esperando um evento que nao vem.
        st.firmware = await this._firmware(cliente).catch(() => null);
        const ligada = st.firmware && (st.firmware.human || st.firmware.motion);
        if (st.firmware && !ligada) {
          if ((cam.detect || 'auto') === 'auto') {
            this.log('detect', `${cam.id}: a camera sabe detectar, mas esta desligada no firmware; passando a olhar o video`);
            try { cliente.unguard(); cliente.close(); } catch (_) {}
            st.cliente = null;
            st.modo = 'motion';
            return this._movimento(cam, st);
          }
          st.erro = 'detecção desligada no firmware da câmera (ligue no app iCSee)';
          this.log('detect', `${cam.id}: alarme conectado, mas a deteccao esta desligada no firmware`);
          return;
        }
        this.log('detect', `${cam.id}: recebendo alarmes da camera` +
          (st.firmware ? ` (humanoide=${st.firmware.human ? 'on' : 'off'}, movimento=${st.firmware.motion ? 'on' : 'off'})` : ''));
      })
      .catch((e) => {
        if (st.cliente !== cliente) return;
        try { cliente.close(); } catch (_) {}
        st.cliente = null;
        this._reagendar(cam, st, e.message);
      });
  }

  // O que o firmware tem ligado. Nem todo firmware expoe os dois blocos, entao
  // ausencia nao e "desligado": so conta o que respondeu.
  async _firmware(cliente) {
    const out = { human: false, motion: false, viu: false };
    for (const [nome, campo] of [['Detect.HumanDetection', 'human'], ['Detect.HumanPedDetection', 'human'],
      ['Detect.MotionDetect', 'motion'], ['Detect.PEA', 'human']]) {
      try {
        const v = await cliente.getConfig(nome);
        const bloco = Array.isArray(v) ? v[0] : v;
        if (!bloco || typeof bloco.Enable === 'undefined') continue;
        out.viu = true;
        if (bloco.Enable) out[campo] = true;
      } catch (_) { /* firmware sem esse bloco: normal */ }
    }
    return out.viu ? out : null;
  }

  // --- gatilho 2: olhar os quadros -----------------------------------------
  // Um ffmpeg por camera, ligado direto na sub-stream, entrega um JPEG a cada
  // detectIntervalSec e cada quadro vai ao YOLO. Custo medido: decodificar a
  // sub-stream (800x448 HEVC) sai a ~70x o tempo real numa thread, ~1,5% de um
  // nucleo; o YOLO leva ~0,3 s por quadro. Tres cameras a cada 3 s ficam em
  // ~30% de UM nucleo.
  //
  // Substitui a diferenca de pixels (scdet) que havia aqui: na cozinha o pico
  // nao passava de 1 com limiar 6, e a analise nunca rodava.
  _movimento(cam, st) {
    const cfg = this.getConfig();
    const seg = Math.max(1, Number(cam.detectIntervalSec) || Number(cfg.detectIntervalSec) || 3);
    const stream = cam.detectStream != null ? Number(cam.detectStream) : 1;
    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostdin',
      ...rtspInputArgs(cam), '-i', rtspUrl(cam, stream),
      '-an', '-vf', `fps=1/${seg},scale=640:-2`,
      '-q:v', '5', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'
    ];
    let proc;
    try { proc = spawn(cfg.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch (e) { return this._reagendar(cam, st, e.message); }
    st.proc = proc;
    st.conectado = true; st.erro = null;
    st.intervaloSeg = seg;

    // Os JPEGs chegam colados no stdout: corta em SOI (FFD8) ... EOI (FFD9).
    // Dentro dos dados comprimidos um FF vem sempre seguido de 00, entao FFD9
    // so aparece como fim de imagem.
    let buf = Buffer.alloc(0);
    proc.stdout.on('data', (d) => {
      buf = buf.length ? Buffer.concat([buf, d]) : d;
      for (;;) {
        const ini = buf.indexOf(SOI);
        if (ini < 0) { buf = Buffer.alloc(0); break; }
        const fim = buf.indexOf(EOI, ini + 2);
        if (fim < 0) { if (ini > 0) buf = buf.subarray(ini); break; }
        const jpeg = Buffer.from(buf.subarray(ini, fim + 2));
        buf = buf.subarray(fim + 2);
        st.falhas = 0;
        st.ultimaAmostra = Date.now();
        // YOLO ocupado com esta camera: descarta o quadro em vez de enfileirar
        // imagem velha -- o proximo chega em poucos segundos
        if (st.analisando) continue;
        st.analisando = true;
        this._analisar(cam.id, 'quadro', false, jpeg).finally(() => { st.analisando = false; });
      }
      if (buf.length > 4e6) buf = Buffer.alloc(0);   // nunca deveria: lixo no stdout
    });
    proc.stdout.on('error', () => {});
    proc.on('error', (e) => { if (st.proc === proc) { st.proc = null; this._reagendar(cam, st, e.message); } });
    proc.on('close', () => {
      if (st.proc !== proc) return;
      st.proc = null;
      this._reagendar(cam, st, 'ffmpeg de quadros encerrou');
    });
  }

  // --- confirmacao ---------------------------------------------------------
  // Uma pessoa parada dispara o alarme sem parar; o intervalo minimo evita
  // rodar o modelo dezenas de vezes pelo mesmo alguem.
  _agendarAnalise(camId, motivo) {
    const st = this.cams.get(camId);
    const cfg = this.getConfig();
    const intervalo = Math.max(1000, Number(cfg.detectCooldownMs) || 4000);
    if (st && Date.now() - st.ultimaAnalise < intervalo) return;
    if (st) st.ultimaAnalise = Date.now();
    if (this.analisando >= ANALISES_SIMULTANEAS) {
      if (this.fila.length > 8) return;  // enxurrada: melhor perder um quadro que empilhar
      this.fila.push([camId, motivo]);
      return;
    }
    this._analisar(camId, motivo);
  }

  _proxima() {
    const p = this.fila.shift();
    if (p) this._analisar(p[0], p[1]);
  }

  async analisarAgora(camId, motivo = 'pedido pelo painel') {
    return this._analisar(camId, motivo, true);
  }

  async _analisar(camId, motivo, manual = false, jpegPronto = null) {
    const cfg = this.getConfig();
    const cam = cfg.cameras.find(c => c.id === camId);
    if (!cam) return null;
    this.analisando++;
    try {
      const stream = cam.detectStream != null ? Number(cam.detectStream) : 1;
      const jpeg = jpegPronto || await frame(streamName(cam.id, stream));

      // Sem YOLO o alarme da camera vira o evento direto: menos confiavel, mas
      // e o que ela mesma achou -- melhor que ficar mudo.
      if (!this.yolo.disponivel()) {
        // Um quadro amostrado nao e evidencia de nada: sem o modelo, o modo de
        // quadros criaria um "alerta" a cada 3 s. So o alarme da camera vale.
        if (!manual && motivo !== 'quadro') {
          const snap = this.events.saveSnap(`sem-modelo-${Date.now().toString(36)}`, jpeg);
          this.events.add({ type: 'person', camId: cam.id, snap, score: null,
            text: `${cam.name}: ${motivo} (sem o modelo: nao da para confirmar se e gente)`,
            meta: { confirmado: false, motivo } });
        }
        return null;
      }

      // Uma passada do modelo para tudo o que o dono mandou olhar. Pessoa esta
      // sempre na lista; veiculo e animal entram por Ajustes -> Deteccao.
      const grupos = ['pessoa', ...(cfg.detectClasses || []).filter(g => g !== 'pessoa')];
      const objetos = await this.yolo.detectar(jpeg, grupos);
      const st = this.cams.get(cam.id);
      const zonas = cam.zones || [];
      // Pe do objeto (base da caixa), nao o centro: e onde ele pisa que diz se
      // esta no portao ou na calcada do vizinho.
      const comZona = objetos.map(p => {
        const px = p.box.x + p.box.w / 2, py = p.box.y + p.box.h;
        const z = zonas.find(zn => zn.points && zn.points.length >= 3 && dentro(px, py, zn.points));
        return Object.assign({}, p, { zone: z ? z.name : null, zoneId: z ? z.id : null });
      });
      const pessoas = comZona.filter(p => p.grupo === 'pessoa');
      // "ultimo" no modo de quadros = a ultima vez que HOUVE gente no quadro,
      // dentro da zona ou nao. E o que responde "passei na frente e ele viu?"
      if (st && pessoas.length && motivo === 'quadro') st.ultimo = Date.now();

      // Com zonas definidas, quem esta fora delas nao conta: e assim que a rua,
      // a calcada e o quintal do vizinho param de gerar alerta.
      const naZona = (lista) => (zonas.length ? lista.filter(p => p.zone) : lista);
      const resultado = { pessoas, ignorado: true };

      const gente = naZona(pessoas);
      if (gente.length) {
        const r = await this._registrar(cam, jpeg, 'person', gente, motivo);
        Object.assign(resultado, { ignorado: false, ev: r.ev, novo: r.novo });
      }
      // Veiculo e animal so sao noticia quando CHEGAM (ver lib/parados.js). Sem
      // o estado da camera (analise pedida a mao numa camera desligada) nao ha
      // memoria para comparar, entao nao se registra nada.
      const resto = naZona(comZona.filter(p => p.grupo !== 'pessoa'));
      const chegaram = st ? st.parados.novos(resto) : [];
      for (const [grupo, tipo] of [['veiculo', 'vehicle'], ['animal', 'animal']]) {
        const lista = chegaram.filter(p => p.grupo === grupo);
        if (!lista.length) continue;
        await this._registrar(cam, jpeg, tipo, lista, motivo);
        resultado.ignorado = false;
      }
      resultado.outros = comZona.filter(p => p.grupo !== 'pessoa');
      return resultado;
    } catch (e) {
      this.log('detect', `${camId}: falhou ao analisar (${e.message})`);
      return null;
    } finally {
      this.analisando--;
      this._proxima();
    }
  }

  // Foto marcada + evento de um tipo ('person', 'vehicle', 'animal').
  async _registrar(cam, jpeg, tipo, valem, motivo) {
    const zona = valem.find(p => p.zone);
    const marcado = await this._marcar(jpeg, valem).catch(() => jpeg);
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const snap = this.events.saveSnap(id, marcado);
    const onde = zona && zona.zone ? zona.zone : cam.name;
    const quantas = valem.length;
    // "no <zona>" erraria o genero em metade dos nomes ("no Cozinha"); o ponto
    // medio nao tem esse problema e combina com o resto do painel
    const melhor = valem.reduce((a, b) => (b.score > a.score ? b : a));
    const nome = tipo === 'person' ? (quantas === 1 ? 'Pessoa' : `${quantas} pessoas`)
      : quantas === 1 ? melhor.rotulo.charAt(0).toUpperCase() + melhor.rotulo.slice(1)
        : `${quantas} ${tipo === 'vehicle' ? 'veículos' : 'animais'}`;
    const meta = { motivo, boxes: valem.map(p => p.box) };
    if (tipo !== 'person') meta.rotulos = valem.map(p => p.rotulo);
    const { ev, novo } = this.events.add({
      type: tipo, camId: cam.id, zone: zona ? zona.zone : null,
      count: quantas, score: melhor.score, snap, text: `${nome} · ${onde}`, meta
    });
    // o registro do PC conta a mesma historia do painel: o que virou alerta e
    // o que a triagem deixou so na auditoria (com o motivo)
    const fora = ev.triagem && ev.triagem.passa === false ? ` -- so no registro: ${ev.triagem.motivo}` : '';
    if (novo || fora) this.log('detect', `${cam.id}: ${ev.text} (${motivo})${fora}`);
    return { ev, novo };
  }

  // Desenha a caixa em volta de cada pessoa. Vale o ffmpeg extra: no aviso do
  // celular, "pessoa no portao" com a pessoa circulada se resolve num relance,
  // e sem a caixa a foto de madrugada nao diz nada.
  _marcar(jpeg, pessoas) {
    if (!pessoas.length) return Promise.resolve(jpeg);
    const caixas = pessoas.map(p => {
      const b = p.box;
      return `drawbox=x=iw*${b.x.toFixed(4)}:y=ih*${b.y.toFixed(4)}:` +
        `w=iw*${b.w.toFixed(4)}:h=ih*${b.h.toFixed(4)}:color=#22d37a:t=3`;
    }).join(',');
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'image2pipe', '-i', 'pipe:0',
      '-vf', caixas, '-frames:v', '1', '-q:v', '5', '-f', 'mjpeg', 'pipe:1'];
    return new Promise((resolve, reject) => {
      const proc = spawn(this.getConfig().ffmpeg, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      const partes = [];
      const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_) {} }, DESENHA_MS);
      proc.stdout.on('data', d => partes.push(d));
      proc.on('error', (e) => { clearTimeout(timer); reject(e); });
      proc.on('close', () => {
        clearTimeout(timer);
        const out = Buffer.concat(partes);
        out.length ? resolve(out) : reject(new Error('ffmpeg nao desenhou'));
      });
      proc.stdin.on('error', () => {});
      proc.stdin.end(jpeg);
    });
  }

  // O que a camera sabe detectar sozinha, para o painel poder dizer "sua camera
  // tem deteccao humanoide, mas esta desligada -- ligue no app iCSee".
  async probe(camId) {
    const cam = this.getConfig().cameras.find(c => c.id === camId);
    if (!cam) throw Object.assign(new Error('camera inexistente'), { status: 404 });
    if (cam.model !== 'xiongmai') return { model: cam.model, alarme: false, motivo: 'so as Xiongmai falam DVRIP' };
    const cliente = new DvripClient(cam);
    cliente.on('error', () => {});
    try {
      await cliente.connect();
      const out = { model: cam.model, alarme: true, deteccoes: {} };
      for (const nome of ['Detect.HumanDetection', 'Detect.MotionDetect', 'Detect.HumanPedDetection', 'Detect.PEA']) {
        try {
          const v = await cliente.getConfig(nome);
          if (v) out.deteccoes[nome] = Array.isArray(v) ? v[0] : v;
        } catch (_) { /* firmware sem esse bloco: normal */ }
      }
      return out;
    } finally { try { cliente.close(); } catch (_) {} }
  }

  status() {
    const out = {};
    for (const [id, st] of this.cams) {
      out[id] = { modo: st.modo, modoDesejado: st.modoDesejado, conectado: st.conectado,
        ultimo: st.ultimo || null, erro: st.erro, firmware: st.firmware,
        ultimaAmostra: st.ultimaAmostra || null, intervaloSeg: st.intervaloSeg || null };
    }
    return { cameras: out, modelo: this.yolo.status(), analisando: this.analisando, fila: this.fila.length };
  }
}

module.exports = Detector;
