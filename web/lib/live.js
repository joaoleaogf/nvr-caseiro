'use strict';
// Ao vivo sob demanda: transcodifica o sub-stream (H.265) -> H.264 HLS.
// So gasta CPU enquanto alguem esta assistindo; para sozinho apos IDLE_MS.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { rtspUrl, rtspInputArgs } = require('./config');

const IDLE_MS = 15000; // para o ffmpeg se ninguem pedir segmentos por 15s

class LiveManager {
  constructor(getConfig, log) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.sessions = new Map(); // camId -> { proc, dir, stream, lastAccess }
    this.root = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-live-'));
    this._seq = 0;
    this._sweep = setInterval(() => this._reap(), 5000);
    if (this._sweep.unref) this._sweep.unref();
  }

  // Resolve o stream pedido (0=HD principal, 1=SD sub) para uma camera.
  resolve(camId, streamPref) {
    const cam = this.getConfig().cameras.find(c => c.id === camId);
    if (!cam) return null;
    const stream = (streamPref === 0 || streamPref === 1) ? streamPref : Number(cam.liveStream) || 0;
    return { cam, stream, key: `${camId}|${stream}` };
  }

  // Garante uma sessao ativa e devolve o diretorio HLS dela.
  // Cada qualidade tem sua propria sessao: dois clientes assistindo a mesma
  // camera em qualidades diferentes nao brigam pelo mesmo ffmpeg.
  ensure(camId, streamPref) {
    const r = this.resolve(camId, streamPref);
    if (!r) return null;
    const { cam, stream: want, key } = r;

    let s = this.sessions.get(key);
    if (s) { s.lastAccess = Date.now(); return s; }

    // Diretorio novo a cada sessao: no Windows o ffmpeg recem-morto ainda pode
    // segurar os .ts por um instante, e reusar a pasta daria EPERM.
    const cfg = this.getConfig();
    const dir = path.join(this.root, `${camId}-${want}-${++this._seq}`);
    fs.mkdirSync(dir, { recursive: true });
    const url = rtspUrl(cam, want);
    const args = [
      ...rtspInputArgs(cam),
      '-fflags', 'nobuffer', '-flags', 'low_delay',
      '-i', url,
      '-an',
      '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency',
      '-g', '30', '-sc_threshold', '0', '-pix_fmt', 'yuv420p',
      '-f', 'hls', '-hls_time', '1', '-hls_list_size', '4',
      '-hls_flags', 'delete_segments+omit_endlist+independent_segments',
      '-hls_segment_type', 'mpegts',
      '-hls_segment_filename', path.join(dir, 'seg%d.ts'),
      path.join(dir, 'stream.m3u8')
    ];
    const proc = spawn(cfg.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] });
    s = { proc, dir, camId, stream: want, lastAccess: Date.now() };
    this.sessions.set(key, s);
    this.log('live', `ao vivo iniciado ${camId} stream=${want} pid=${proc.pid}`);
    proc.on('exit', () => {
      const cur = this.sessions.get(key);
      if (cur && cur.proc === proc) this.sessions.delete(key);
    });
    proc.on('error', (e) => this.log('live', `erro ao vivo ${camId}: ${e.message}`));
    return s;
  }

  touch(camId, streamPref) {
    const r = this.resolve(camId, streamPref);
    const s = r && this.sessions.get(r.key);
    if (s) s.lastAccess = Date.now();
  }

  filePath(camId, streamPref, file) {
    const r = this.resolve(camId, streamPref);
    const s = r && this.sessions.get(r.key);
    if (!s) return null;
    // impede path traversal
    const safe = path.basename(file);
    return path.join(s.dir, safe);
  }

  // Sessoes ativas por camera (o painel mostra quem esta transcodificando).
  status() {
    const out = {};
    for (const s of this.sessions.values()) {
      const cur = out[s.camId] || (out[s.camId] = { streams: [] });
      cur.streams.push(s.stream);
    }
    return out;
  }

  _stop(key, s, msg) {
    try { s.proc.kill('SIGKILL'); } catch (_) {}
    this.sessions.delete(key);
    this._rmDir(s.dir, 3);
    if (msg) this.log('live', msg);
  }

  // O ffmpeg pode demorar a soltar o handle dos .ts; tenta de novo em vez de estourar.
  _rmDir(dir, tries) {
    try { fs.rmSync(dir, { recursive: true, force: true }); }
    catch (e) {
      if (tries > 0) setTimeout(() => this._rmDir(dir, tries - 1), 2000).unref?.();
    }
  }

  _reap() {
    const now = Date.now();
    for (const [id, s] of this.sessions) {
      if (now - s.lastAccess > IDLE_MS) this._stop(id, s, `ao vivo encerrado (ocioso) ${s.camId} stream=${s.stream}`);
    }
  }

  stopAll() {
    for (const [, s] of this.sessions) { try { s.proc.kill('SIGKILL'); } catch (_) {} }
    this.sessions.clear();
    try { fs.rmSync(this.root, { recursive: true, force: true }); } catch (_) {}
  }
}

module.exports = LiveManager;
