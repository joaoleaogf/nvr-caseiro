'use strict';
// Quem esta em casa, pelo celular no Wi-Fi.
//
// Por que nao por camera: numa sub-stream 800x448, um rosto a 5 m tem uns 20 px
// -- reconhecimento facial nao tem com o que trabalhar. Ja o celular carrega um
// identificador estavel o dia todo, funciona no escuro, atravessa parede e nao
// grava imagem de ninguem. Para "quem esta em casa", e a ferramenta certa.
//
// Como funciona: manda um pacote UDP para cada IP da rede (o proprio Windows
// precisa resolver o MAC para enviar, e isso preenche a tabela ARP) e depois le
// `arp -a` uma vez so. Sao 254 pacotes e UM processo, em vez de 254 pings.
const { execFile } = require('child_process');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORTA_CUTUCAO = 9;      // discard: ninguem responde, e nao e esse o ponto
const ENVIO_MS = 4;           // espacamento entre pacotes, para nao afogar o Wi-Fi
const ESPERA_ARP_MS = 1500;   // tempo entre cutucar e ler a tabela

// Celular dorme o Wi-Fi e some da tabela por minutos mesmo com a pessoa em casa.
// Por isso "saiu" so vale depois de um bom tempo sumido -- um alerta de saida
// errado e pior que um alerta atrasado.
const SUMIU_MS = 12 * 60000;

const normalizaMac = (m) => String(m || '').toLowerCase().replace(/[^0-9a-f]/g, '')
  .replace(/(.{2})(?=.)/g, '$1:');

class Presence {
  constructor(getConfig, log, events) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.events = events;
    this.running = false;
    this.timer = null;
    this.dispositivos = new Map();  // mac -> { mac, ip, visto, desde }
    this.emCasa = new Map();        // pessoaId -> { desde }
    this.primeiraVarredura = true;
    this.ultimaVarredura = 0;
    this.erro = null;
  }

  _arquivo() { return path.join(this.getConfig().outBase, 'events', 'presenca.json'); }

  start() {
    if (this.running) return;
    this.running = true;
    this._restaurar();
    const laco = () => {
      if (!this.running) return;
      this.scan().catch(e => { this.erro = e.message; })
        .then(() => {
          if (!this.running) return;
          const s = Math.max(20, Number(this.getConfig().presenceIntervalSec) || 60);
          this.timer = setTimeout(laco, s * 1000);
          if (this.timer.unref) this.timer.unref();
        });
    };
    laco();
    this.log('presenca', 'varredura de presenca iniciada');
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // Quem estava em casa antes de o servidor reiniciar. Sem isto, todo reinicio
  // anunciaria a casa inteira chegando de novo.
  _restaurar() {
    try {
      const d = JSON.parse(fs.readFileSync(this._arquivo(), 'utf8'));
      for (const [mac, v] of Object.entries(d.dispositivos || {})) this.dispositivos.set(mac, v);
      for (const [id, v] of Object.entries(d.emCasa || {})) this.emCasa.set(id, v);
      this.primeiraVarredura = false;
    } catch (_) { /* primeira vez: normal */ }
  }

  _salvar() {
    try {
      fs.mkdirSync(path.dirname(this._arquivo()), { recursive: true });
      fs.writeFileSync(this._arquivo(), JSON.stringify({
        dispositivos: Object.fromEntries(this.dispositivos),
        emCasa: Object.fromEntries(this.emCasa)
      }));
    } catch (_) {}
  }

  // A rede local do PC (a mesma das cameras). Só /24 -- e o caso de casa.
  _rede() {
    const cfg = this.getConfig();
    if (cfg.presenceSubnet) return String(cfg.presenceSubnet).replace(/\.\d+$/, '');
    for (const ifaces of Object.values(os.networkInterfaces() || {})) {
      for (const i of ifaces || []) {
        if (i.family !== 'IPv4' || i.internal) continue;
        if (/^(169\.254|127\.)/.test(i.address)) continue;
        return i.address.replace(/\.\d+$/, '');
      }
    }
    return null;
  }

  // Cutuca todos os IPs da faixa para a tabela ARP ficar cheia.
  _cutucar(base) {
    return new Promise((resolve) => {
      const sock = dgram.createSocket('udp4');
      sock.on('error', () => { try { sock.close(); } catch (_) {} resolve(); });
      sock.bind(() => {
        try { sock.setBroadcast(true); } catch (_) {}
        let n = 1;
        const manda = () => {
          if (!this.running || n > 254) {
            return setTimeout(() => { try { sock.close(); } catch (_) {} resolve(); }, ESPERA_ARP_MS);
          }
          sock.send(Buffer.from([0]), PORTA_CUTUCAO, `${base}.${n++}`, () => {});
          setTimeout(manda, ENVIO_MS);
        };
        manda();
      });
    });
  }

  // Le a tabela ARP. Linha a linha, procurando um IP e um MAC em cada uma: o
  // `arp -a` do Windows muda de rotulo conforme o idioma ("Tipo"/"Type") e o do
  // Linux inverte a ordem ("? (10.0.0.2) at aa:bb:.."), e assim os dois servem.
  _lerArp() {
    return new Promise((resolve) => {
      execFile('arp', ['-a'], { windowsHide: true, maxBuffer: 4e6 }, (err, stdout) => {
        if (err && !stdout) return resolve([]);
        const achados = [];
        for (const linha of String(stdout || '').split(/\r?\n/)) {
          const ip = /(\d{1,3}(?:\.\d{1,3}){3})/.exec(linha);
          const mac = /\b([0-9a-f]{2}(?:[-:][0-9a-f]{2}){5})\b/i.exec(linha);
          if (!ip || !mac) continue;
          const m = normalizaMac(mac[1]);
          // broadcast e multicast nao sao o celular de ninguem
          if (m === 'ff:ff:ff:ff:ff:ff' || /^(01:00:5e|33:33)/.test(m)) continue;
          achados.push({ ip: ip[1], mac: m });
        }
        resolve(achados);
      });
    });
  }

  async scan() {
    const base = this._rede();
    if (!base) { this.erro = 'nao achei a rede local'; return this.state(); }
    await this._cutucar(base);
    const vistos = await this._lerArp();
    this.erro = null;
    this.ultimaVarredura = Date.now();
    const agora = Date.now();

    for (const { ip, mac } of vistos) {
      const d = this.dispositivos.get(mac);
      if (d) { d.ip = ip; d.visto = agora; }
      else this.dispositivos.set(mac, { mac, ip, visto: agora, desde: agora });
    }
    // dispositivo que nao aparece ha uma semana some da lista (celular de visita)
    for (const [mac, d] of this.dispositivos) {
      if (agora - d.visto > 7 * 86400000 && !this._dono(mac)) this.dispositivos.delete(mac);
    }

    this._reconciliar(agora);
    this._salvar();
    // quem quiser saber o que a rede mostrou agora (ex.: reencontrar camera
    // que mudou de IP) recebe a lista crua desta varredura
    if (this.aoVarrer) { try { this.aoVarrer(vistos); } catch (e) { this.log('presenca', e.message); } }
    this.primeiraVarredura = false;
    // depois de saber quem esta em casa (e nao antes: a primeira varredura so
    // conta depois desta linha)
    if (this.depoisDaVarredura) { try { this.depoisDaVarredura(); } catch (e) { this.log('presenca', e.message); } }
    return this.state();
  }

  // MAC de um IP especifico. O navegador nunca entrega o MAC do aparelho (nenhum
  // entrega, por privacidade), mas o servidor ve o IP de origem do pedido e a
  // tabela ARP faz a traducao -- e assim "este e o meu celular" funciona sem o
  // morador ter de caçar o endereco nas configuracoes do telefone.
  async macDoIp(ip) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(String(ip || ''))) return null;
    await new Promise((resolve) => {
      const sock = dgram.createSocket('udp4');
      sock.on('error', () => { try { sock.close(); } catch (_) {} resolve(); });
      sock.bind(() => sock.send(Buffer.from([0]), PORTA_CUTUCAO, ip, () => {
        setTimeout(() => { try { sock.close(); } catch (_) {} resolve(); }, 600);
      }));
    });
    const vistos = await this._lerArp();
    const achado = vistos.find(v => v.ip === ip);
    if (!achado) return null;
    const d = this.dispositivos.get(achado.mac);
    const agora = Date.now();
    if (d) { d.ip = ip; d.visto = agora; }
    else this.dispositivos.set(achado.mac, { mac: achado.mac, ip, visto: agora, desde: agora });
    return achado.mac;
  }

  _dono(mac) {
    return (this.getConfig().people || []).find(p => (p.macs || []).some(m => normalizaMac(m) === mac));
  }

  // Traduz "estes MACs apareceram" em chegou/saiu, com a histerese.
  _reconciliar(agora) {
    const pessoas = this.getConfig().people || [];
    for (const p of pessoas) {
      const macs = (p.macs || []).map(normalizaMac).filter(Boolean);
      if (!macs.length) continue;
      const visto = macs.reduce((max, m) => {
        const d = this.dispositivos.get(m);
        return d && d.visto > max ? d.visto : max;
      }, 0);
      const estava = this.emCasa.has(p.id);
      const esta = visto > 0 && agora - visto < SUMIU_MS;

      if (esta && !estava) {
        this.emCasa.set(p.id, { desde: agora });
        // Na primeira varredura depois de subir o servidor, quem ja estava em
        // casa nao "chegou" agora: so registra, sem avisar ninguem.
        if (!this.primeiraVarredura) {
          this.events.add({ type: 'arrival', who: [p.id], text: `${p.name} chegou em casa`,
            meta: { pessoa: p.id, nome: p.name } });
        }
      } else if (!esta && estava) {
        const desde = this.emCasa.get(p.id).desde;
        this.emCasa.delete(p.id);
        if (!this.primeiraVarredura) {
          this.events.add({ type: 'departure', who: [p.id], text: `${p.name} saiu`,
            meta: { pessoa: p.id, nome: p.name, ficouMs: agora - desde } });
        }
      }
    }
    // pessoa removida da configuracao nao fica presa em casa para sempre
    const ids = new Set(pessoas.map(p => p.id));
    for (const id of this.emCasa.keys()) if (!ids.has(id)) this.emCasa.delete(id);
  }

  // A casa esta vazia? true/false, ou null quando nao da para saber: antes da
  // primeira varredura (logo depois de o servidor subir) ou sem nenhum morador
  // com aparelho cadastrado. Quem usa decide o que fazer com o "nao sei" -- para
  // aviso, o certo e avisar (melhor um aviso a mais que um ladrao a menos).
  casaVazia() {
    if (this.primeiraVarredura || !this.ultimaVarredura) return null;
    const comAparelho = (this.getConfig().people || []).filter(p => (p.macs || []).length);
    if (!comAparelho.length) return null;
    return !comAparelho.some(p => this.emCasa.has(p.id));
  }

  // `completo` = pedido da rede de casa. De fora nao vao MAC nem a lista de
  // aparelhos sem dono: o painel remoto so mostra nome e se a pessoa esta em casa.
  state(completo = true, comDesconhecidos = true) {
    const cfg = this.getConfig();
    const pessoas = (cfg.people || []).map(p => {
      const macs = (p.macs || []).map(normalizaMac).filter(Boolean);
      const visto = macs.reduce((max, m) => {
        const d = this.dispositivos.get(m);
        return d && d.visto > max ? d.visto : max;
      }, 0);
      const casa = this.emCasa.get(p.id);
      const base = { id: p.id, name: p.name, emCasa: !!casa,
        desde: casa ? casa.desde : null, visto: visto || null };
      return completo ? Object.assign(base, { macs }) : base;
    });
    // dispositivos ainda sem dono, para o painel oferecer "de quem e este?"
    const conhecidos = new Set(pessoas.flatMap(p => p.macs));
    const soltos = [...this.dispositivos.values()]
      .filter(d => !conhecidos.has(d.mac))
      .sort((a, b) => b.visto - a.visto)
      .slice(0, 60);
    return {
      pessoas,
      quantos: pessoas.filter(p => p.emCasa).length,
      desconhecidos: completo && comDesconhecidos ? soltos : [],
      ultimaVarredura: this.ultimaVarredura || null,
      erro: this.erro
    };
  }
}

module.exports = Presence;
