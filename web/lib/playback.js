'use strict';
// Reproducao de gravacoes no navegador. As gravacoes sao MKV com HEVC, que a maioria
// dos navegadores nao toca: converte sob demanda para HLS H.264 (na GPU, se
// configurado) a partir de um ponto do arquivo, e para sozinho quando ninguem assiste.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const IDLE_MS = 30000;   // encerra a conversao se ninguem pedir segmentos por 30s
const MAX_SESSIONS = 4;  // limite de conversoes simultaneas
const READ_RATE = 10;    // converte no maximo 10x o tempo real (o painel toca ate 8x)
const BURST_S = 15;      // ...mas os primeiros 15 s saem sem freio (playlist na hora)

class Playback {
  constructor(getConfig, log) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.sessions = new Map(); // camId|arquivo|inicio -> { proc, dir, lastAccess }
    this.root = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-play-'));
    this._seq = 0;
    this._sweep = setInterval(() => this._reap(), 5000);
    if (this._sweep.unref) this._sweep.unref();
  }

  // So aceita .mkv dentro da pasta da camera (impede path traversal).
  _recording(camId, file) {
    const cfg = this.getConfig();
    const cam = cfg.cameras.find(c => c.id === camId);
    const name = path.basename(String(file || ''));
    if (!cam || !name.toLowerCase().endsWith('.mkv')) return null;
    const fp = path.join(cfg.outBase, cam.id, name);
    return fs.existsSync(fp) ? fp : null;
  }

  // Garante a conversao de <arquivo> a partir de <start> segundos; devolve a sessao.
  ensure(camId, file, start) {
    const fp = this._recording(camId, file);
    if (!fp) return null;
    const ss = Math.max(0, Math.floor(Number(start) || 0));
    const key = `${camId}|${path.basename(fp)}|${ss}`;
    let s = this.sessions.get(key);
    if (s) { s.lastAccess = Date.now(); return s; }
    if (this.sessions.size >= MAX_SESSIONS) this._stopOldest();

    const cfg = this.getConfig();
    const dir = path.join(this.root, String(++this._seq));
    fs.mkdirSync(dir, { recursive: true });
    const gpu = cfg.liveHardware === 'cuda';
    const args = [
      ...(gpu ? ['-hwaccel', 'cuda'] : []),
      // Sem limite de velocidade o ffmpeg converte o resto do arquivo inteiro na
      // frente do player: medido em 73x tempo real, 30 min de video e 463 MB de
      // .ts em 25 s -- para assistir 10 s. E sao ate 4 sessoes ao mesmo tempo.
      // Com a rajada inicial o primeiro playlist sai na mesma hora, e 10x tempo
      // real fica na frente de quem assiste mesmo a 8x (o painel acelera ate
      // isso), ainda ~7x menos trabalho que sem freio.
      '-readrate_initial_burst', String(BURST_S), '-readrate', String(READ_RATE),
      '-ss', String(ss), '-i', fp,
      '-map', '0:v:0', '-map', '0:a:0?',
      ...(gpu ? ['-c:v', 'h264_nvenc', '-preset', 'p2'] : ['-c:v', 'libx264', '-preset', 'veryfast']),
      '-pix_fmt', 'yuv420p', '-g', '60', '-c:a', 'aac', '-b:a', '64k',
      '-f', 'hls', '-hls_time', '4', '-hls_list_size', '0', '-hls_playlist_type', 'event',
      '-hls_segment_filename', path.join(dir, 'seg%d.ts'),
      path.join(dir, 'index.m3u8')
    ];
    const proc = spawn(cfg.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] });
    s = { proc, dir, lastAccess: Date.now() };
    this.sessions.set(key, s);
    this.log('play', `reproducao ${camId} ${path.basename(fp)} desde ${ss}s pid=${proc.pid}`);
    proc.on('error', (e) => this.log('play', `erro ffmpeg: ${e.message}`));
    return s;
  }

  filePath(s, name) { return path.join(s.dir, path.basename(String(name))); }

  status() { return { sessions: this.sessions.size }; }

  _stop(key, s) {
    try { s.proc.kill('SIGKILL'); } catch (_) {}
    this.sessions.delete(key);
    this._rmDir(s.dir, 3);
  }

  // O ffmpeg pode demorar a soltar o handle dos .ts no Windows; tenta de novo.
  _rmDir(dir, tries) {
    try { fs.rmSync(dir, { recursive: true, force: true }); }
    catch (_) { if (tries > 0) setTimeout(() => this._rmDir(dir, tries - 1), 2000).unref?.(); }
  }

  _stopOldest() {
    let oldest = null;
    for (const [key, s] of this.sessions) if (!oldest || s.lastAccess < oldest[1].lastAccess) oldest = [key, s];
    if (oldest) this._stop(oldest[0], oldest[1]);
  }

  _reap() {
    const now = Date.now();
    for (const [key, s] of this.sessions) if (now - s.lastAccess > IDLE_MS) this._stop(key, s);
  }

  stopAll() {
    for (const [key, s] of this.sessions) { try { s.proc.kill('SIGKILL'); } catch (_) {} this.sessions.delete(key); }
    try { fs.rmSync(this.root, { recursive: true, force: true }); } catch (_) {}
  }
}

module.exports = Playback;
