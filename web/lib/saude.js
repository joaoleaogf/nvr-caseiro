'use strict';
// Saude da casa: o que pode dar errado sem ninguem perceber vira alerta.
//
//   - camera sem sinal: nenhum video gravado por OFFLINE_MS. O painel ja mostrava
//     isso, mas so para quem abrisse o painel -- e camera cortada de madrugada e
//     justamente quando ninguem esta olhando.
//   - disco apertado: perto do minimo, a retencao comeca a apagar gravacao antes
//     do prazo. Um aviso por dia, nao um por minuto.
//   - resumo do dia: uma vez por dia, no horario escolhido.
//
// Tudo vira evento (entra no feed e segue a mesma regra de aviso do resto).
const storage = require('./storage');
const { passou } = require('./events');

const TICK_MS = 60000;
const OFFLINE_MS = 5 * 60000;
const DISCO_REPETE_MS = 24 * 3600000;

const hhmm = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const dia = (ms) => new Date(ms).toLocaleDateString('sv');
const minutos = (ms) => {
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ' ' + String(m % 60).padStart(2, '0') : ''}`;
};

class Saude {
  constructor(getConfig, log, { events, recorder, presence }) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.events = events;
    this.recorder = recorder;
    this.presence = presence;
    this.foraDoAr = new Map();   // camId -> desde (ms)
    this.discoAvisadoEm = 0;
    this.disco = null;
    this.timer = null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick().catch(e => this.log('saude', e.message)), TICK_MS);
    if (this.timer.unref) this.timer.unref();
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  async tick(agora = Date.now()) {
    const cfg = this.getConfig();
    this._cameras(cfg, agora);
    await this._disco(cfg, agora);
    this._resumo(cfg, agora);
  }

  _cameras(cfg, agora) {
    for (const cam of cfg.cameras) {
      const ha = this.recorder.semGravarHa(cam.id);
      const fora = this.foraDoAr.get(cam.id);
      if (ha >= OFFLINE_MS && !fora) {
        const desde = agora - ha;
        this.foraDoAr.set(cam.id, desde);
        this.events.add({ type: 'offline', camId: cam.id, t: agora,
          text: `${cam.name} sem sinal desde ${hhmm(desde)}`, meta: { desde } });
      } else if (ha < OFFLINE_MS && fora) {
        this.foraDoAr.delete(cam.id);
        this.events.add({ type: 'online', camId: cam.id, t: agora,
          text: `${cam.name} voltou (ficou ${minutos(agora - fora)} sem sinal)`, meta: { desde: fora } });
      }
    }
    // camera removida nao fica "fora do ar" para sempre
    for (const id of [...this.foraDoAr.keys()]) if (!cfg.cameras.some(c => c.id === id)) this.foraDoAr.delete(id);
  }

  async _disco(cfg, agora) {
    const d = await storage.diskUsage(cfg).catch(() => null);
    this.disco = d;
    const minimo = (Number(cfg.minFreeGB) || 0) * 1e9;
    if (!d || !d.total || !minimo) return;
    const apertado = d.free < minimo * 1.5;
    if (!apertado) { this.discoAvisadoEm = 0; return; }
    if (agora - this.discoAvisadoEm < DISCO_REPETE_MS) return;
    this.discoAvisadoEm = agora;
    this.events.add({ type: 'disco', t: agora,
      text: `Disco quase cheio: ${(d.free / 1e9).toFixed(0)} GB livres (mínimo ${cfg.minFreeGB} GB). ` +
        'As gravações mais antigas começam a ser apagadas antes do prazo.',
      meta: { livre: d.free, total: d.total } });
  }

  // Resumo uma vez por dia, depois do horario configurado (padrao 22:00). O
  // "ja fiz hoje" vem dos proprios eventos: sobrevive a reinicio do servidor.
  _resumo(cfg, agora) {
    const hora = cfg.notify && cfg.notify.resumoHora;
    if (!hora || !/^\d\d:\d\d$/.test(hora)) return;
    const [h, m] = hora.split(':').map(Number);
    const d = new Date(agora);
    if (d.getHours() * 60 + d.getMinutes() < h * 60 + m) return;
    const hoje = dia(agora);
    if (this.events.recent.some(e => e.type === 'resumo' && dia(e.t) === hoje)) return;
    const r = this.resumoDoDia(agora);
    this.events.add({ type: 'resumo', t: agora, text: r.texto, meta: r.dados });
  }

  // "Hoje: 12 alertas de pessoa (Portão 1: 8, Cozinha: 4) · Beiço chegou 22:10 ·
  // Portão 2 ficou 12 min sem sinal". Curto: vai inteiro no aviso do celular.
  resumoDoDia(agora = Date.now()) {
    const cfg = this.getConfig();
    const hoje = dia(agora);
    // so o que passou na triagem: o resumo do dia conta ALERTAS, nao tudo o que
    // as cameras registraram (o numero de filtrados vai no fim, como nota)
    const tudoDoDia = this.events.recent.filter(e => dia(e.t) === hoje && e.t <= agora);
    const doDia = tudoDoDia.filter(passou);
    const filtrados = tudoDoDia.length - doDia.length;
    const nome = (id) => (cfg.cameras.find(c => c.id === id) || {}).name || id;

    const porLugar = new Map();
    for (const e of doDia.filter(x => x.type === 'person')) {
      const onde = e.zone || nome(e.camId);
      porLugar.set(onde, (porLugar.get(onde) || 0) + 1);
    }
    const pessoas = [...porLugar.values()].reduce((a, b) => a + b, 0);
    const partes = [];
    partes.push(pessoas
      ? `${pessoas} ${pessoas === 1 ? 'alerta' : 'alertas'} de pessoa (${[...porLugar].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v}`).join(', ')})`
      : 'nenhum alerta de pessoa');

    // de cada morador, a ultima chegada do dia
    const chegadas = new Map();
    for (const e of doDia.filter(x => x.type === 'arrival')) {
      const quem = (e.meta && e.meta.nome) || (e.text || '').replace(/ chegou.*/, '');
      chegadas.set(quem, e.t);
    }
    if (chegadas.size) partes.push([...chegadas].map(([q, t]) => `${q} chegou ${hhmm(t)}`).join(', '));

    const quedas = doDia.filter(x => x.type === 'offline');
    if (quedas.length) {
      const cams = [...new Set(quedas.map(q => nome(q.camId)))];
      partes.push(`${quedas.length} ${quedas.length === 1 ? 'queda' : 'quedas'} de câmera (${cams.join(', ')})`);
    }
    const portao = doDia.filter(x => x.type === 'portao');
    if (portao.length) partes.push(`portão esquecido aberto ${portao.length}×`);

    const emCasa = this.presence ? this.presence.state(false).pessoas.filter(p => p.emCasa).map(p => p.name) : [];
    if (emCasa.length) partes.push(`em casa agora: ${emCasa.join(', ')}`);

    if (filtrados) partes.push(`${filtrados} ${filtrados === 1 ? 'registro filtrado' : 'registros filtrados'} pela triagem`);

    const texto = partes.join(' · ');
    return { texto: texto.charAt(0).toUpperCase() + texto.slice(1),
      dados: { pessoas, porLugar: Object.fromEntries(porLugar), quedas: quedas.length, filtrados, emCasa } };
  }

  status() {
    const cfg = this.getConfig();
    const cameras = {};
    for (const cam of cfg.cameras) {
      const fora = this.foraDoAr.get(cam.id);
      cameras[cam.id] = { semSinalDesde: fora || null, semGravarMs: this.recorder.semGravarHa(cam.id) };
    }
    return { cameras, disco: this.disco };
  }
}

module.exports = Saude;
