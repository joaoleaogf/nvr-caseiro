'use strict';
// Miniaturas das gravacoes: um quadro JPEG de <t> segundos de um .mkv, para a
// barra de tempo do painel (um "quadro" a cada intervalo, como num editor).
// As gravacoes nunca mudam depois de fechadas, entao o quadro fica guardado em
// disco e vale para sempre. Poucos ffmpeg ao mesmo tempo: cada miniatura e um
// salto + um quadro decodificado, barato, mas 20 de uma vez travariam o PC.
const { spawn } = require('child_process');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const HEIGHT = 192;      // 342x192 numa camera 16:9: nitido na tira e serve de previa
const MAX_RUNNING = 4;    // ffmpeg simultaneos (uma miniatura leva ~120 ms; o PC tem 12 nucleos)
const MAX_WAITING = 24;   // fila: acima disso recusa (o painel pede de novo depois)
const KILL_MS = 15000;    // arquivo corrompido/quadro inexistente: nao insiste

class Thumbs {
  constructor(getConfig, log) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.jobs = new Map();  // chave -> Promise<string|null>
    this.waiting = [];      // () => void
    this.running = 0;
    this.procs = new Set();
  }

  // So aceita .mkv dentro da pasta da camera (impede path traversal).
  _recording(camId, file) {
    const cfg = this.getConfig();
    const cam = cfg.cameras.find(c => c.id === camId);
    const name = path.basename(String(file || ''));
    if (!cam || !name.toLowerCase().endsWith('.mkv')) return null;
    const fp = path.join(cfg.outBase, cam.id, name);
    return fs.existsSync(fp) ? { fp, name } : null;
  }

  // Caminho do quadro no cache. Fica em <outBase>/.thumbs/<camera>/<arquivo>/<t>.jpg
  // para a retencao poder apagar junto com a gravacao.
  cacheDir(camId, name) {
    return path.join(this.getConfig().outBase, '.thumbs', path.basename(camId), path.basename(name));
  }

  // Promise<string|null> com o caminho do jpg; null = nao existe esse quadro.
  // Lanca { status: 503 } se a fila estiver cheia.
  get(camId, file, seconds) {
    const rec = this._recording(camId, file);
    if (!rec) return Promise.resolve(null);
    const t = Math.min(86400, Math.max(0, Math.floor(Number(seconds) || 0)));
    const dir = this.cacheDir(camId, rec.name);
    const out = path.join(dir, `${t}.jpg`);
    if (fs.existsSync(out)) return Promise.resolve(out);

    const key = `${camId}|${rec.name}|${t}`;
    const pending = this.jobs.get(key);
    if (pending) return pending;
    if (this.waiting.length >= MAX_WAITING) {
      const e = new Error('muitas miniaturas na fila'); e.status = 503; return Promise.reject(e);
    }

    const job = new Promise((resolve) => {
      const go = () => { this.running++; this._extract(rec.fp, dir, out, t, resolve); };
      if (this.running < MAX_RUNNING) go(); else this.waiting.push(go);
    }).finally(() => {
      this.jobs.delete(key);
      this.running--;
      const next = this.waiting.shift();
      if (next) next();
    });
    this.jobs.set(key, job);
    return job;
  }

  _extract(src, dir, out, t, resolve) {
    const cfg = this.getConfig();
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
    const tmp = `${out}.${process.pid}.tmp.jpg`;
    // -ss antes do -i: salta pelo indice ate o quadro-chave anterior (rapido).
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin',
      '-ss', String(t), '-i', src,
      '-frames:v', '1', '-an', '-vf', `scale=-2:${HEIGHT}`, '-q:v', '6',
      '-f', 'mjpeg', '-y', tmp];
    let proc;
    try { proc = spawn(cfg.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] }); }
    catch (e) { this.log('thumb', `erro ffmpeg: ${e.message}`); return resolve(null); }
    this.procs.add(proc);
    const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_) {} }, KILL_MS);
    const done = (okPath) => { clearTimeout(timer); this.procs.delete(proc); resolve(okPath); };
    proc.on('error', (e) => { this.log('thumb', `erro ffmpeg: ${e.message}`); done(null); });
    proc.on('close', () => {
      let size = 0;
      try { size = fs.statSync(tmp).size; } catch (_) {}
      if (!size) { try { fs.unlinkSync(tmp); } catch (_) {} return done(null); }
      try { fs.renameSync(tmp, out); } catch (_) { return done(null); }
      done(out);
    });
  }

  // Limpeza do cache, junto com a retencao: primeiro as miniaturas de gravacoes
  // que nao existem mais, depois as menos recentes se passar de thumbCacheMB.
  // O teto existe porque navegar no zoom de 15 s gera 240 quadros por hora de
  // gravacao: o caso comum e uns poucos MB, mas o teto evita a surpresa.
  // Tudo async de proposito: o cache pode ter milhares de arquivos e um
  // readdir/stat sincrono nisso travaria o servidor, que no meio esta
  // repassando video ao vivo.
  async prune(cfg) {
    const base = path.join(cfg.outBase, '.thumbs');
    let cams = [];
    try { cams = await fsp.readdir(base); } catch (_) { return; }
    const alive = [];  // { fp, size, mtime }
    for (const camId of cams) {
      const camDir = path.join(base, camId);
      const known = cfg.cameras.some(c => c.id === camId);
      let recs = [];
      try { recs = await fsp.readdir(camDir); } catch (_) { continue; }
      for (const name of recs) {
        const dir = path.join(camDir, name);
        const existe = await fsp.stat(path.join(cfg.outBase, camId, name)).then(() => true, () => false);
        if (!known || !existe) {
          try { await fsp.rm(dir, { recursive: true, force: true }); } catch (_) {}
          continue;
        }
        let files = [];
        try { files = await fsp.readdir(dir); } catch (_) { continue; }
        await Promise.all(files.map(f => fsp.stat(path.join(dir, f))
          .then(st => alive.push({ fp: path.join(dir, f), size: st.size, mtime: st.mtimeMs }))
          .catch(() => {})));
      }
    }

    const cap = Math.max(0, Number(cfg.thumbCacheMB) || 0) * 1e6;
    let total = alive.reduce((n, f) => n + f.size, 0);
    if (!cap || total <= cap) return;
    alive.sort((a, b) => a.mtime - b.mtime);
    const target = cap * 0.85;  // sobra folga para nao limpar a cada passada
    let removed = 0;
    for (const f of alive) {
      if (total <= target) break;
      try { await fsp.unlink(f.fp); } catch (_) { continue; }
      total -= f.size; removed++;
    }
    this.log('thumb', `cache passou de ${(cap / 1e6).toFixed(0)} MB: apagadas ${removed} miniaturas menos recentes`);
  }

  stopAll() {
    this.waiting.length = 0;
    for (const p of this.procs) { try { p.kill('SIGKILL'); } catch (_) {} }
    this.procs.clear();
  }
}

module.exports = Thumbs;
