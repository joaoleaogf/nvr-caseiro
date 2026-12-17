'use strict';
// Ao vivo com audio (MSE/WebRTC) via go2rtc, gerenciado pelo servidor Node.
// Gera o go2rtc.yaml a partir do nvr.config.json (tem senhas -> fora do git) e
// reinicia o processo se cair. A API do go2rtc escuta so em 127.0.0.1: acesso de
// fora passa pelo proxy autenticado do servidor (proxyHttp/proxyUpgrade).
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { rtspUrl, CONFIG_PATH } = require('./config');

const API_PORT = 1984;
const YAML_PATH = path.join(path.dirname(CONFIG_PATH), 'go2rtc.yaml');
const q = s => JSON.stringify(String(s)); // string JSON e um escalar YAML valido

// <id> = HD (principal), <id>_sd = SD (sub)
function streamName(camId, stream) { return stream === 1 ? `${camId}_sd` : camId; }

function sources(cfg, cam, stream) {
  const name = streamName(cam.id, stream);
  const url = rtspUrl(cam, stream);
  const hw = cfg.liveHardware ? `#hardware=${cfg.liveHardware}` : '';
  if (cam.model === 'yoosee') {
    // Yoosee: RTSP so via UDP (o cliente RTSP do go2rtc nao faz) e o HEVC dela nao
    // abre num segundo ffmpeg encadeado. Um unico ffmpeg ja entrega H.264 (+ AAC no HD).
    return [`ffmpeg:${url}#input=rtsp/udp#video=h264${hw}` + (stream === 0 ? '#audio=aac' : '')];
  }
  return [
    url,
    // o navegador (MSE) nao toca o PCMA das cameras: AAC sob demanda
    `ffmpeg:${name}#audio=aac`,
    // navegador sem HEVC: H.264 sob demanda (na GPU, se configurado)
    `ffmpeg:${name}#video=h264${hw}`
  ];
}

function buildYaml(cfg) {
  const out = [
    'api:', `  listen: "127.0.0.1:${API_PORT}"`,
    'rtsp:', '  listen: "127.0.0.1:8554"',
    'webrtc:', '  listen: ":8555"',
    'ffmpeg:', `  bin: ${q(cfg.ffmpeg)}`,
    'log:', '  level: warn',
    'streams:'
  ];
  for (const cam of cfg.cameras) {
    for (const s of [0, 1]) {
      out.push(`  ${streamName(cam.id, s)}:`);
      for (const src of sources(cfg, cam, s)) out.push(`    - ${q(src)}`);
    }
  }
  return out.join('\n') + '\n';
}

const mask = s => String(s).replace(/\/\/[^@\s]*@/g, '//***@').replace(/password=[^_&\s]*/g, 'password=***');

class Go2rtc {
  constructor(getConfig, log) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.proc = null;
    this.running = false;
    this.yaml = '';
  }

  start() {
    if (this.running) return;
    this.running = true;
    this._spawn();
  }

  stop() {
    this.running = false;
    this._kill();
  }

  // Regrava o yaml e reinicia so se mudou (camera adicionada/editada/removida).
  sync() {
    if (!this.running || buildYaml(this.getConfig()) === this.yaml) return;
    this.log('live', 'cameras mudaram; reiniciando go2rtc');
    this._kill();
    setTimeout(() => { if (this.running && !this.proc) this._spawn(); }, 1000);
  }

  // Derruba e sobe de novo (ao voltar de suspensao as conexoes RTSP dele tambem
  // ficam penduradas). O handler de exit ignora o processo antigo, entao o
  // religamento fica por conta daqui.
  restart() {
    if (!this.running) return;
    this._kill();
    setTimeout(() => { if (this.running && !this.proc) this._spawn(); }, 1000).unref?.();
  }

  status() { return { running: !!this.proc, pid: this.proc ? this.proc.pid : null }; }

  _kill() {
    const p = this.proc;
    this.proc = null; // o handler de exit ignora processos substituidos
    if (p) { try { p.kill('SIGKILL'); } catch (_) {} }
  }

  _spawn() {
    const cfg = this.getConfig();
    this.yaml = buildYaml(cfg);
    fs.writeFileSync(YAML_PATH, this.yaml);
    const proc = spawn(cfg.go2rtc, ['-config', YAML_PATH], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = proc;
    // sem pid = o spawn falhou (caminho errado do binario); o handler de 'error'
    // explica o porque logo em seguida
    this.log('live', proc.pid ? `go2rtc iniciado pid=${proc.pid}` : 'go2rtc nao subiu');
    const onOutput = (d) => String(d).split(/\r?\n/).forEach(line => {
      if (/\b(WRN|ERR|FTL)\b/.test(line)) this.log('go2rtc', mask(line).slice(0, 200));
    });
    proc.stdout.on('data', onOutput);
    proc.stderr.on('data', onOutput);
    proc.on('exit', (code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      if (!this.running) return;
      this.log('live', `go2rtc caiu (code=${code}); reiniciando em 5s`);
      setTimeout(() => { if (this.running && !this.proc) this._spawn(); }, 5000);
    });
    proc.on('error', (e) => this.log('live', `erro go2rtc: ${e.message}`));
  }
}

// Um quadro JPEG da camera, como Buffer, para uso interno do servidor (o
// detector). O go2rtc ja mantem a conexao RTSP viva, entao sai em ~100 ms sem
// abrir ffmpeg nenhum -- bem mais barato que um snapshot pelo ffmpeg.
function frame(streamName, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: API_PORT, method: 'GET',
      path: `/api/frame.jpeg?src=${encodeURIComponent(streamName)}`,
      timeout: timeoutMs
    }, (r) => {
      if (r.statusCode !== 200) { r.resume(); return reject(new Error(`go2rtc respondeu ${r.statusCode}`)); }
      const partes = [];
      r.on('data', d => partes.push(d));
      r.on('end', () => {
        const b = Buffer.concat(partes);
        b.length ? resolve(b) : reject(new Error('quadro vazio'));
      });
    });
    req.on('timeout', () => req.destroy(new Error('go2rtc demorou demais para o quadro')));
    req.on('error', reject);
    req.end();
  });
}

// Encaminha uma requisicao HTTP (ex.: frame.jpeg, stream.mp4) para a API local.
function proxyHttp(req, res, pathAndQuery) {
  const up = http.request({
    host: '127.0.0.1', port: API_PORT, method: 'GET', path: pathAndQuery,
    headers: { accept: req.headers.accept || '*/*' }
  }, (r) => {
    res.writeHead(r.statusCode, {
      'Content-Type': r.headers['content-type'] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    r.pipe(res);
  });
  up.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end('go2rtc indisponivel');
  });
  res.on('close', () => up.destroy());
  up.end();
}

// Encaminha um upgrade WebSocket (MSE/WebRTC do go2rtc) sem interpretar os frames.
// Origin nao e repassado: a checagem de acesso ja foi feita pelo servidor.
function proxyUpgrade(req, socket, head, pathAndQuery) {
  const up = net.connect(API_PORT, '127.0.0.1', () => {
    const lines = [`GET ${pathAndQuery} HTTP/1.1`, `Host: 127.0.0.1:${API_PORT}`];
    for (const [k, v] of Object.entries(req.headers)) {
      if (/^(upgrade|connection|sec-websocket-(key|version|extensions|protocol))$/i.test(k)) lines.push(`${k}: ${v}`);
    }
    up.write(lines.join('\r\n') + '\r\n\r\n');
    if (head && head.length) up.write(head);
    socket.pipe(up).pipe(socket);
  });
  const done = () => { up.destroy(); socket.destroy(); };
  up.on('error', done);
  socket.on('error', done);
  up.on('close', () => socket.destroy());
  socket.on('close', () => up.destroy());
}

module.exports = { Go2rtc, buildYaml, streamName, frame, proxyHttp, proxyUpgrade, YAML_PATH };
