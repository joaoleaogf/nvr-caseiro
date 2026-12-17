'use strict';
// Motor de gravacao: mantem 1 ffmpeg por camera, gravando em segmentos MKV.
// Video em copy (sem recodificar, ~0% CPU). Reinicia sozinho se a camera cair.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { rtspUrl, rtspInputArgs, recordVideoArgs } = require('./config');

// Um ffmpeg pendurado (conexao RTSP que morreu sem FIN: PC suspenso, Wi-Fi da
// camera caindo) continua vivo sem gravar nada, e ai ninguem o substitui. Ele
// publica no stdout quanto ja gravou (-progress); o watchdog olha se esse numero
// ANDA -- e nao so se veio alguma linha -- para nao ser enganado por um ffmpeg
// que segue reportando o mesmo tempo.
const STALL_MS = 60000;      // sem progresso por 60 s -> mata e sobe outro
const WATCHDOG_MS = 15000;   // de quanto em quanto tempo conferir
const RESTART_MS = 5000;     // espera antes de subir outro
const RESTART_MAX_MS = 60000;// camera fora do ar: nao insiste a cada 5 s para sempre
const SHORT_RUN_MS = 20000;  // viveu menos que isso = nao chegou a gravar

class Recorder {
  constructor(getConfig, log) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.procs = new Map();   // camId -> { proc, since, restarts, lastExit, alive, gravado, fails }
    this.running = false;
    this.timers = new Map();  // camId -> timer do proximo restart
    // Ultima vez que cada camera gravou de fato (progresso subiu). Sobrevive as
    // trocas de ffmpeg: e o que o monitor de saude usa para "sem sinal ha 5 min".
    this.gravouEm = new Map();
    this.ligadoEm = 0;
    this.ativadaEm = new Map();   // camId -> quando voltou a dever gravar (fim da privacidade)
    // Quem decide se a camera deve gravar agora (privacidade). Padrao: todas.
    this.ativa = () => true;
    this.watchdog = setInterval(() => this._checkStalled(), WATCHDOG_MS);
    if (this.watchdog.unref) this.watchdog.unref();
  }

  isRunning() { return this.running; }

  start() {
    if (this.running) return;
    this.running = true;
    this.ligadoEm = Date.now();
    this.log('rec', 'motor de gravacao iniciado');
    this.sync();
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    for (const [, s] of this.procs) {
      try { s.proc.kill('SIGKILL'); } catch (_) {}
    }
    this.procs.clear();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.log('rec', 'motor de gravacao parado');
  }

  // Garante que cada camera configurada tenha (ou nao) um ffmpeg vivo.
  sync() {
    if (!this.running) return;
    const cfg = this.getConfig();
    const wanted = new Set(cfg.cameras.filter(c => this.ativa(c)).map(c => c.id));
    const agora = Date.now();
    for (const id of wanted) if (!this.ativadaEm.has(id)) this.ativadaEm.set(id, agora);
    for (const id of [...this.ativadaEm.keys()]) if (!wanted.has(id)) this.ativadaEm.delete(id);
    // encerra gravacoes de cameras removidas
    for (const [id, s] of this.procs) {
      if (!wanted.has(id)) { try { s.proc.kill('SIGKILL'); } catch (_) {} this.procs.delete(id); }
    }
    for (const [id, t] of this.timers) {
      if (!wanted.has(id)) { clearTimeout(t); this.timers.delete(id); }
    }
    for (const cam of cfg.cameras) {
      if (!wanted.has(cam.id)) continue;
      if (!this.procs.has(cam.id) && !this.timers.has(cam.id)) this._spawn(cfg, cam);
    }
  }

  // Derruba tudo e sobe de novo agora (usado ao voltar de suspensao/hibernacao,
  // quando os sockets RTSP morreram mas o ffmpeg ainda nao percebeu).
  restartAll(motivo) {
    if (!this.running) return;
    for (const [id, s] of this.procs) {
      s.fails = 0; // nao e falha da camera: nao vale backoff
      this.log('rec', `reiniciando ${id}${motivo ? ' (' + motivo + ')' : ''}`);
      try { s.proc.kill('SIGKILL'); } catch (_) {}
    }
    // cameras que estavam no intervalo de espera voltam a tentar ja
    for (const [id, t] of this.timers) { clearTimeout(t); this.timers.delete(id); }
    this.sync();
  }

  // Religa uma camera so (ex.: o IP dela mudou). As outras seguem gravando.
  reiniciar(camId, motivo) {
    if (!this.running) return;
    const s = this.procs.get(camId);
    const t = this.timers.get(camId);
    if (t) { clearTimeout(t); this.timers.delete(camId); }
    if (s) {
      s.fails = 0;
      this.log('rec', `reiniciando ${camId}${motivo ? ' (' + motivo + ')' : ''}`);
      try { s.proc.kill('SIGKILL'); } catch (_) {}
    } else this.sync();
  }

  _spawn(cfg, cam) {
    const outDir = path.join(cfg.outBase, cam.id);
    try { fs.mkdirSync(outDir, { recursive: true }); } catch (_) {}
    const url = rtspUrl(cam, cam.recordStream);
    const template = path.join(outDir, '%Y-%m-%d_%H-%M-%S.mkv');
    const args = [
      ...rtspInputArgs(cam),
      '-use_wallclock_as_timestamps', '1',
      '-i', url,
      '-map', '0:v', '-map', '0:a?',
      '-c:v', 'copy', ...recordVideoArgs(cam), '-c:a', 'aac', '-b:a', '64k',
      '-f', 'segment', '-segment_time', String(cfg.segmentSeconds || 3600),
      '-reset_timestamps', '1', '-strftime', '1',
      // batimento do watchdog: uma linha por segundo no stdout enquanto grava
      '-nostats', '-progress', 'pipe:1',
      template
    ];
    const proc = spawn(cfg.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const prev = this.procs.get(cam.id);
    const state = { proc, since: Date.now(), restarts: prev ? prev.restarts : 0,
      lastExit: null, alive: Date.now(), gravado: -1, fails: prev ? prev.fails || 0 : 0 };
    this.procs.set(cam.id, state);
    this.log('rec', `gravando ${cam.id} (${cam.ip}) pid=${proc.pid}`);

    // -progress escreve blocos "chave=valor"; out_time_us e quanto ja foi gravado.
    let resto = '';
    proc.stdout.on('data', (d) => {
      resto += d;
      const linhas = resto.split('\n');
      resto = linhas.pop();
      for (const l of linhas) {
        const m = /^out_time_us=(\d+)/.exec(l);
        if (!m) continue;
        const us = Number(m[1]);
        if (us > state.gravado) { state.gravado = us; state.alive = Date.now(); this.gravouEm.set(cam.id, state.alive); }
      }
    });
    proc.stdout.on('error', () => {});

    // 'close' e nao 'exit': quando o proprio spawn falha (caminho errado do
    // ffmpeg) o Node so emite 'error' + 'close', e sem isto a camera ficaria
    // marcada como gravando para sempre.
    proc.on('close', (code) => {
      const cur = this.procs.get(cam.id);
      if (!cur || cur.proc !== proc) return; // substituido, ignora
      cur.lastExit = { code, at: Date.now() };
      this.procs.delete(cam.id);
      if (!this.running) return;
      // So conta como falha se nem chegou a gravar: uma camera que gravou horas e
      // caiu agora merece a nova tentativa rapida.
      const fails = (Date.now() - cur.since < SHORT_RUN_MS) ? (cur.fails || 0) + 1 : 0;
      const wait = Math.min(RESTART_MAX_MS, RESTART_MS * Math.pow(2, Math.min(fails, 4)));
      this.log('rec', `${cam.id} caiu (code=${code}); reiniciando em ${Math.round(wait / 1000)}s`);
      const timer = setTimeout(() => {
        this.timers.delete(cam.id);
        if (!this.running) return;
        const c2 = this.getConfig().cameras.find(x => x.id === cam.id);
        if (!c2 || !this.ativa(c2)) return;
        this._spawn(this.getConfig(), c2);
        const s = this.procs.get(cam.id);
        if (s) { s.restarts = cur.restarts + 1; s.fails = fails; }
      }, wait);
      if (timer.unref) timer.unref();
      this.timers.set(cam.id, timer);
    });
    proc.on('error', (err) => this.log('rec', `erro ffmpeg ${cam.id}: ${err.message}`));
  }

  // Mata quem parou de reportar progresso; o handler de exit sobe outro.
  _checkStalled() {
    if (!this.running) return;
    const now = Date.now();
    for (const [id, s] of this.procs) {
      if (now - s.alive < STALL_MS) continue;
      this.log('rec', `${id} travado sem gravar ha ${Math.round((now - s.alive) / 1000)}s; derrubando`);
      s.alive = now; // nao repete o aviso enquanto o processo nao morre
      try { s.proc.kill('SIGKILL'); } catch (_) {}
    }
  }

  // Desde quando a camera nao grava (ms), ou 0 se esta gravando. Conta a partir
  // de quando o motor ligou, para uma camera que nunca gravou tambem aparecer.
  semGravarHa(camId) {
    if (!this.running || !this.ativadaEm.has(camId)) return 0;   // parada de proposito
    const ultimo = Math.max(this.gravouEm.get(camId) || 0, this.ligadoEm, this.ativadaEm.get(camId));
    return Math.max(0, Date.now() - ultimo);
  }

  status() {
    const out = {};
    for (const [id, s] of this.procs) {
      out[id] = { recording: true, pid: s.proc.pid, since: s.since, restarts: s.restarts, alive: s.alive };
    }
    return out;
  }
}

module.exports = Recorder;
