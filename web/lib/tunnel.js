'use strict';
// Acesso de fora de casa: cloudflared (Cloudflare Tunnel) gerenciado pelo servidor.
// A operadora usa CGNAT, entao nao ha porta aberta no roteador: o PC abre uma conexao
// de saida para a Cloudflare e o HTTP/WebSocket do hostname publico chega em localhost.
// So sobe se existir tunnelConfig E o painel tiver senha.
const { spawn } = require('child_process');
const fs = require('fs');

class Tunnel {
  constructor(getConfig, log) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.proc = null;
    this.running = false;
    this.connections = 0;
  }

  _allowed(cfg) {
    if (!cfg.tunnelConfig || !fs.existsSync(cfg.tunnelConfig)) return false;
    if (!cfg.password) { this.log('tunnel', 'tunel NAO iniciado: defina a senha do painel antes de expor'); return false; }
    return true;
  }

  start() {
    this.running = true;
    if (!this.proc && this._allowed(this.getConfig())) this._spawn();
  }

  stop() {
    this.running = false;
    this._kill();
  }

  // Chamado quando as configuracoes mudam (ex.: senha removida -> derruba o tunel).
  sync() {
    if (!this.running) return;
    const cfg = this.getConfig();
    if (this.proc && !cfg.password) { this.log('tunnel', 'senha removida: tunel encerrado'); this._kill(); }
    else if (!this.proc && cfg.password && cfg.tunnelConfig && fs.existsSync(cfg.tunnelConfig)) this._spawn();
  }

  status() { return { running: !!this.proc, connections: this.connections }; }

  _kill() {
    const p = this.proc;
    this.proc = null;
    this.connections = 0;
    if (p) { try { p.kill('SIGKILL'); } catch (_) {} }
  }

  _spawn() {
    const cfg = this.getConfig();
    const proc = spawn(cfg.cloudflared, ['tunnel', '--no-autoupdate', '--config', cfg.tunnelConfig, 'run'],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = proc;
    this.connections = 0;
    this.log('tunnel', `cloudflared iniciado pid=${proc.pid}`);
    const onOutput = (d) => String(d).split(/\r?\n/).forEach(line => {
      if (/Registered tunnel connection/.test(line)) {
        this.connections++;
        const loc = /location=(\S+)/.exec(line);
        this.log('tunnel', `conectado a Cloudflare${loc ? ' (' + loc[1] + ')' : ''}`);
      } else if (/\b(ERR|WRN)\b/.test(line)) {
        this.log('tunnel', line.replace(/^\S+\s+/, '').slice(0, 200));
      }
    });
    proc.stdout.on('data', onOutput);
    proc.stderr.on('data', onOutput);
    proc.on('exit', (code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.connections = 0;
      if (!this.running) return;
      this.log('tunnel', `cloudflared caiu (code=${code}); reiniciando em 10s`);
      setTimeout(() => { if (this.running && !this.proc && this._allowed(this.getConfig())) this._spawn(); }, 10000);
    });
    proc.on('error', (e) => this.log('tunnel', `erro cloudflared: ${e.message}`));
  }
}

module.exports = Tunnel;
