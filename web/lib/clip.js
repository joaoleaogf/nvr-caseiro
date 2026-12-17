'use strict';
// Clipe de um alerta: os segundos em volta do evento, recortados da gravacao e
// convertidos para MP4 H.264 -- o formato que o WhatsApp e qualquer celular
// tocam. A gravacao e MKV/HEVC, que metade dos aparelhos nao abre.
//
// Sob demanda (so quando alguem pede) e guardado por uns dias: o mesmo clipe
// costuma ser pedido de novo (compartilhou, alguem abriu, pediu outra vez).
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const storage = require('./storage');

// o alerta leva a hora da analise, ~5 s depois do quadro (ver o painel): a
// folga antes cobre isso e o instante em que a pessoa entra no quadro
const ANTES_MS = 10000, DEPOIS_MS = 5000;
const MAX_MS = 60000;              // um alerta longo vira um clipe de 1 min, nao de 20
const FFMPEG_MS = 90000;
const GUARDA_MS = 3 * 86400000;

class Clipes {
  constructor(getConfig, log) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.fazendo = new Map();       // id do evento -> promessa (dois pedidos, um ffmpeg)
  }

  dir() { return path.join(this.getConfig().outBase, 'events', 'clips'); }

  // Onde fica o clipe do evento, gerando se preciso. Devolve { arquivo, nome }.
  async obter(ev) {
    if (this.fazendo.has(ev.id)) return this.fazendo.get(ev.id);
    const p = this._obter(ev).finally(() => this.fazendo.delete(ev.id));
    this.fazendo.set(ev.id, p);
    return p;
  }

  async _obter(ev) {
    const cfg = this.getConfig();
    const cam = cfg.cameras.find(c => c.id === ev.camId);
    if (!cam) throw erro(404, 'camera do alerta nao existe mais');
    const de = ev.t - ANTES_MS;
    const ate = Math.min((ev.endT || ev.t) + DEPOIS_MS, de + MAX_MS);
    const seg = (storage.listRecordings(cfg, cam.id) || [])
      .find(it => it.startMs && it.startMs <= ev.t && ev.t < it.startMs + it.durationMs + 60000);
    if (!seg) throw erro(404, 'nao ha gravacao desse momento (a camera nao estava gravando ou a gravacao ja foi apagada)');

    const nome = `${cam.name}-${carimbo(ev.t)}.mp4`.replace(/[\\/:*?"<>|]+/g, '-');
    const arquivo = path.join(this.dir(), `${ev.id}.mp4`);
    // pronto e completo: o evento ja tinha terminado quando o clipe foi feito
    try {
      const st = fs.statSync(arquivo);
      if (st.size > 0 && st.mtimeMs >= ate) return { arquivo, nome };
    } catch (_) { /* ainda nao existe */ }

    fs.mkdirSync(this.dir(), { recursive: true });
    this._faxina();
    const inicio = Math.max(0, (Math.max(de, seg.startMs) - seg.startMs) / 1000);
    const dur = Math.max(1, (ate - Math.max(de, seg.startMs)) / 1000);
    const gpu = cfg.liveHardware === 'cuda';
    const tmp = arquivo + '.tmp.mp4';
    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      ...(gpu ? ['-hwaccel', 'cuda'] : []),
      '-ss', inicio.toFixed(1), '-i', path.join(cfg.outBase, cam.id, seg.name), '-t', dur.toFixed(1),
      '-map', '0:v:0', '-map', '0:a:0?',
      ...(gpu ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '28'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26']),
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k',
      // indice no comeco: o celular comeca a tocar antes de baixar tudo
      '-movflags', '+faststart', tmp
    ];
    await rodar(cfg.ffmpeg, args);
    const st = fs.statSync(tmp);
    if (!st.size) throw erro(500, 'o ffmpeg nao gerou o clipe');
    fs.renameSync(tmp, arquivo);
    this.log('evt', `clipe de ${ev.id}: ${dur.toFixed(0)} s de ${cam.id}/${seg.name}`);
    return { arquivo, nome };
  }

  _faxina() {
    const agora = Date.now();
    let nomes = [];
    try { nomes = fs.readdirSync(this.dir()); } catch (_) { return; }
    for (const n of nomes) {
      const fp = path.join(this.dir(), n);
      try { if (agora - fs.statSync(fp).mtimeMs > GUARDA_MS) fs.unlinkSync(fp); } catch (_) {}
    }
  }
}

function rodar(bin, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    proc.stderr.on('data', d => { if (err.length < 2000) err += d; });
    const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_) {} }, FFMPEG_MS);
    proc.on('error', (e) => { clearTimeout(timer); reject(e); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      code === 0 ? resolve() : reject(erro(500, `ffmpeg falhou ao cortar o clipe: ${err.trim().split('\n').pop() || code}`));
    });
  });
}

function erro(status, msg) { return Object.assign(new Error(msg), { status }); }
const dois = n => String(n).padStart(2, '0');
function carimbo(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}_${dois(d.getHours())}-${dois(d.getMinutes())}-${dois(d.getSeconds())}`;
}

module.exports = Clipes;
