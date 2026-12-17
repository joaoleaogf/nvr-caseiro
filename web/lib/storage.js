'use strict';
// Retencao (apaga gravacoes antigas), uso de disco e listagem de arquivos.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

// Retencao: por idade e, se o disco apertar, pelos mais antigos.
async function cleanup(cfg, log) {
  const age = removeByAge(cfg, log);
  const space = await removeForSpace(cfg, log);
  return { removed: age.removed + space.removed, freed: age.freed + space.freed };
}

// Apaga .mkv mais antigos que retentionDays em cada pasta de camera.
function removeByAge(cfg, log) {
  const days = Number(cfg.retentionDays) || 7;
  const cutoff = Date.now() - days * 86400000;
  let removed = 0, freed = 0;
  for (const cam of cfg.cameras) {
    const dir = path.join(cfg.outBase, cam.id);
    let files = [];
    try { files = fs.readdirSync(dir); } catch (_) { continue; }
    for (const f of files) {
      if (!f.toLowerCase().endsWith('.mkv')) continue;
      const fp = path.join(dir, f);
      try {
        const st = fs.statSync(fp);
        if (st.mtimeMs < cutoff) { freed += st.size; fs.unlinkSync(fp); removed++; }
      } catch (_) {}
    }
  }
  if (removed && log) log('cleanup', `removidos ${removed} arquivos, liberados ${(freed/1e9).toFixed(1)} GB`);
  return { removed, freed };
}

// Guarda de espaco. A retencao por dias sozinha nao protege de disco cheio: com
// 3 cameras a ~285 MB/h, 7 dias pedem ~48 GB, e quando o volume enche o ffmpeg
// simplesmente para de gravar. Abaixo de minFreeGB vai apagando a gravacao mais
// antiga (de qualquer camera) ate folgar: perder a ponta velha do historico
// custa menos que ficar sem gravar.
function removeForSpace(cfg, log) {
  const minFree = Math.max(0, Number(cfg.minFreeGB) || 0) * 1e9;
  if (!minFree) return Promise.resolve({ removed: 0, freed: 0 });
  return diskUsage(cfg).then((disk) => {
    // Sem uma leitura confiavel do disco a guarda nao age: um "0 livre" vindo de
    // erro apagaria gravacao boa. Fica o aviso no log.
    if (!disk || !disk.total) {
      if (log) log('cleanup', 'nao consegui ler o espaco livre: guarda de disco nao aplicada');
      return { removed: 0, freed: 0 };
    }
    if (disk.free >= minFree) return { removed: 0, freed: 0 };
    // O segmento que esta sendo gravado agora nao entra: apagar o arquivo aberto
    // derrubaria a gravacao.
    const now = Date.now();
    const all = [];
    for (const cam of cfg.cameras) {
      const dir = path.join(cfg.outBase, cam.id);
      let files = [];
      try { files = fs.readdirSync(dir); } catch (_) { continue; }
      for (const f of files) {
        if (!f.toLowerCase().endsWith('.mkv')) continue;
        const fp = path.join(dir, f);
        try {
          const st = fs.statSync(fp);
          if (now - st.mtimeMs < 5 * 60000) continue;
          all.push({ fp, size: st.size, mtime: st.mtimeMs });
        } catch (_) {}
      }
    }
    all.sort((a, b) => a.mtime - b.mtime);
    let free = disk.free, removed = 0, freed = 0;
    for (const f of all) {
      if (free >= minFree) break;
      try { fs.unlinkSync(f.fp); } catch (_) { continue; }
      free += f.size; freed += f.size; removed++;
    }
    if (log) {
      const de = `${(disk.free / 1e9).toFixed(1)} GB livres, minimo ${(minFree / 1e9).toFixed(0)} GB`;
      if (removed) log('cleanup', `disco apertado (${de}): apagadas ${removed} gravacoes mais antigas, ${(freed / 1e9).toFixed(1)} GB`);
      else log('cleanup', `disco apertado (${de}) e nao havia gravacao antiga para apagar`);
      if (free < minFree) log('cleanup', `ainda faltam ${((minFree - free) / 1e9).toFixed(1)} GB: libere espaco ou reduza a retencao`);
    }
    return { removed, freed };
  });
}

// Espaco livre do volume que contem outBase. O fs.statfs responde em ~2 ms; o
// PowerShell que fazia este trabalho levava ~620 ms e nascia um processo a cada
// consulta -- e o painel consulta a cada 30 s, por aba aberta. Fica de reserva
// para Node < 18.15 (statfs) e para volume que nao responda.
function diskUsage(cfg) {
  const drive = (path.parse(cfg.outBase).root || 'C:\\').replace(/\\$/, '');
  if (!fs.statfs) return diskUsageShell(drive);
  return new Promise((resolve) => {
    fs.statfs(cfg.outBase, (err, st) => {
      const total = st && st.blocks * st.bsize;
      if (err || !total) return resolve(diskUsageShell(drive));
      const free = st.bavail * st.bsize;
      resolve({ drive, free, used: total - free, total });
    });
  });
}

function diskUsageShell(drive) {
  return new Promise((resolve) => {
    const ps = `$d=Get-PSDrive -Name '${drive[0]}'; ` +
      `[pscustomobject]@{free=$d.Free;used=$d.Used} | ConvertTo-Json -Compress`;
    execFile('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(null);
        try {
          const o = JSON.parse(stdout);
          const free = Number(o.free), used = Number(o.used);
          // drive inexistente devolve null nos dois campos: e falha, nao disco cheio
          if (!Number.isFinite(free) || !Number.isFinite(used) || free + used <= 0) return resolve(null);
          resolve({ drive, free, used, total: free + used });
        } catch (_) { resolve(null); }
      });
  });
}

// Resumo por camera: nro de arquivos, tamanho total, arquivo mais recente.
function recordingsSummary(cfg) {
  const out = {};
  for (const cam of cfg.cameras) {
    const dir = path.join(cfg.outBase, cam.id);
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.mkv')); } catch (_) {}
    let size = 0, latest = 0;
    for (const f of files) {
      try { const st = fs.statSync(path.join(dir, f)); size += st.size; if (st.mtimeMs > latest) latest = st.mtimeMs; }
      catch (_) {}
    }
    out[cam.id] = { count: files.length, bytes: size, latest };
  }
  return out;
}

// Instante em que a gravacao comecou, lido do nome (%Y-%m-%d_%H-%M-%S.mkv).
function startOf(name) {
  const m = /(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)-(\d\d)/.exec(name);
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : null;
}

// Lista arquivos de uma camera (mais recentes primeiro).
// startMs/durationMs situam cada arquivo na linha do tempo do painel. A duracao
// vem do mtime (ultima escrita ~ fim da gravacao), que tambem cobre os arquivos
// curtos de quando a camera cai no meio do segmento; o teto e o tamanho do
// segmento, para o arquivo que ainda esta sendo gravado nao esticar demais.
function listRecordings(cfg, camId, limit) {
  const cam = cfg.cameras.find(c => c.id === camId);
  if (!cam) return null;
  const dir = path.join(cfg.outBase, cam.id);
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.mkv')); } catch (_) { return []; }
  const maxMs = (Number(cfg.segmentSeconds) || 3600) * 1000 + 60000;
  const now = Date.now();
  const items = files.map(f => {
    let st; try { st = fs.statSync(path.join(dir, f)); } catch (_) { return null; }
    const startMs = startOf(f);
    return {
      name: f, bytes: st.size, mtime: st.mtimeMs, startMs,
      durationMs: startMs ? Math.max(0, Math.min(st.mtimeMs - startMs, maxMs)) : null,
      growing: now - st.mtimeMs < 3 * 60000
    };
  }).filter(Boolean).sort((a, b) => b.mtime - a.mtime);
  return limit ? items.slice(0, limit) : items;
}

module.exports = { cleanup, diskUsage, recordingsSummary, listRecordings };
