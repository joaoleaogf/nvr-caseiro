'use strict';
// Registro de eventos do NVR: pessoa vista, chegada/saida de morador, alarme da
// camera. Guarda em <outBase>/events/AAAA-MM-DD.jsonl (uma linha por evento) e
// mantem os mais recentes em memoria para o painel nao ler disco a cada consulta.
//
// Dois eventos iguais e grudados no tempo viram UM: uma pessoa parada no portao
// dispara o alarme da camera a cada poucos segundos, e sem isso o painel viraria
// uma cachoeira de avisos identicos. O evento aberto so "cresce" (endT anda, a
// contagem sobe) e notifica uma vez.
//
// Gravar e alertar sao coisas separadas: TUDO fica gravado aqui (a auditoria do
// painel le esta mesma lista), mas cada evento passa pela triagem (`this.triar`,
// ligada em server.js) e leva um `triagem: { passa, regra, motivo }`. Quem nao
// passa fica so no registro -- nao vai para o feed, nao conta no numero vermelho
// e nao toca o celular.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const MEM_MAX = 500;        // eventos recentes em memoria
const SNAP_MAX_MB = 512;    // teto do album de fotos dos eventos

// Quanto tempo um evento do mesmo tipo/camera continua sendo "o mesmo".
const MERGE_MS = {
  person: 45000,   // pessoa que fica parada no quadro
  motion: 45000,
  vehicle: 45000,  // carro manobrando para estacionar
  animal: 45000,
  arrival: 0,      // chegada/saida ja vem com histerese da presenca
  departure: 0,
  note: 0,
  offline: 0, online: 0, disco: 0, resumo: 0, portao: 0
};

const nowDay = (t) => new Date(t).toLocaleDateString('sv');  // AAAA-MM-DD local
// Passou na triagem? Evento antigo (gravado antes de a triagem existir) nao tem
// o campo e conta como alerta -- o historico nao muda de sentido por causa de
// uma versao nova.
const passou = (e) => !e.triagem || e.triagem.passa !== false;

class Events extends EventEmitter {
  constructor(getConfig, log) {
    super();
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.recent = [];          // mais novos no fim
    this.open = new Map();     // `${type}|${camId}|${zone}` -> evento aberto
    this.loaded = false;
    // Ate quando cada pessoa ja viu (chave: e-mail de quem entrou pelo hub, ou
    // 'casa' para quem entrou pela senha/rede). Uma marca d'agua por pessoa em
    // vez de um campo por evento: cabe num arquivo minusculo e sobrevive ao
    // reinicio do servidor. `seenUntil` e a marca antiga, unica para todos:
    // serve de ponto de partida para quem ainda nao tem a sua.
    this.seenUntil = 0;
    this.lidosPor = {};
    // (ev) => { passa, regra, motivo } -- quem liga isto e o server.js
    this.triar = null;
  }

  dir() { return path.join(this.getConfig().outBase, 'events'); }
  snapDir() { return path.join(this.dir(), 'snaps'); }

  // Le de volta os ultimos dias do disco, para o painel nao nascer vazio depois
  // de o servidor reiniciar.
  async load() {
    if (this.loaded) return;
    this.loaded = true;
    const dias = [];
    for (let i = 2; i >= 0; i--) dias.push(nowDay(Date.now() - i * 86400000));
    // Um evento que cresce e regravado a cada atualizacao, entao o arquivo tem
    // varias linhas com o mesmo id: vale a ultima.
    const porId = new Map();
    for (const d of dias) {
      let txt = '';
      try { txt = await fsp.readFile(path.join(this.dir(), `${d}.jsonl`), 'utf8'); } catch (_) { continue; }
      for (const linha of txt.split('\n')) {
        if (!linha.trim()) continue;
        try { const ev = JSON.parse(linha); if (ev && ev.id) porId.set(ev.id, ev); } catch (_) {}
      }
    }
    this.recent = [...porId.values()];
    this.recent.sort((a, b) => a.t - b.t);
    if (this.recent.length > MEM_MAX) this.recent = this.recent.slice(-MEM_MAX);
    try {
      const m = JSON.parse(fs.readFileSync(this._marcaPath(), 'utf8'));
      this.seenUntil = Number(m.seenUntil) || 0;
      this.lidosPor = (m.por && typeof m.por === 'object') ? m.por : {};
    } catch (_) { this.seenUntil = 0; this.lidosPor = {}; }
    if (this.recent.length) this.log('evt', `${this.recent.length} eventos recentes carregados`);
  }

  // Registra um evento. Devolve { ev, novo }: novo=false quando so esticou um
  // evento que ja estava aberto (quem notifica usa isso para nao repetir).
  add(dados) {
    const t = Number(dados.t) || Date.now();
    const tipo = String(dados.type || 'note');
    const chave = `${tipo}|${dados.camId || ''}|${dados.zone || ''}`;
    const janela = MERGE_MS[tipo] != null ? MERGE_MS[tipo] : 30000;

    const aberto = this.open.get(chave);
    if (aberto && janela && t - aberto.endT < janela) {
      aberto.endT = t;
      if (Number(dados.count) > (aberto.count || 0)) aberto.count = Number(dados.count);
      if (Number(dados.score) > (aberto.score || 0)) aberto.score = Number(dados.score);
      // a primeira foto costuma ser a melhor (a pessoa entrando no quadro);
      // so troca se ainda nao havia nenhuma
      if (!aberto.snap && dados.snap) aberto.snap = dados.snap;
      // O evento cresceu: quem tinha sido barrado por "passou reto" ou por um
      // quadro ruim pode ter virado alerta agora. So sobe -- um alerta que ja
      // tocou o celular nao volta para a auditoria.
      let promovido = false;
      if (this.triar && aberto.triagem && aberto.triagem.passa === false) {
        const nova = this.triar(aberto);
        promovido = !!nova.passa;
        aberto.triagem = nova;
      }
      this._persistir(aberto, true);
      this.emit(promovido ? 'event' : 'update', aberto);
      return { ev: aberto, novo: promovido };
    }

    const ev = {
      id: `${t.toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      t, endT: t, type: tipo,
      camId: dados.camId || null,
      zone: dados.zone || null,
      count: dados.count != null ? Number(dados.count) : null,
      score: dados.score != null ? Number(dados.score) : null,
      snap: dados.snap || null,
      who: dados.who || null,
      text: dados.text || '',
      meta: dados.meta || null
    };
    const extra = this.enriquecer && this.enriquecer(ev);
    if (extra) ev.meta = Object.assign({}, ev.meta, extra);
    // depois de enriquecer: a triagem olha o que o enriquecimento acrescentou
    if (this.triar) ev.triagem = this.triar(ev);
    if (janela) this.open.set(chave, ev);
    this.recent.push(ev);
    if (this.recent.length > MEM_MAX) this.recent.shift();
    this._persistir(ev, false);
    this.emit('event', ev);
    return { ev, novo: true };
  }

  // Grava a linha no arquivo do dia. Um evento que cresce e reescrito: a linha
  // antiga fica no arquivo e a leitura fica com a ultima (mesmo id) -- mais
  // barato que reescrever o arquivo inteiro a cada segundo de uma pessoa parada.
  _persistir(ev, atualizacao) {
    const arq = path.join(this.dir(), `${nowDay(ev.t)}.jsonl`);
    try {
      fs.mkdirSync(this.dir(), { recursive: true });
      fs.appendFileSync(arq, JSON.stringify(ev) + '\n');
    } catch (e) {
      if (!atualizacao) this.log('evt', `nao consegui gravar o evento: ${e.message}`);
    }
  }

  // Guarda a foto do evento e devolve o nome do arquivo (ou null).
  saveSnap(id, jpeg) {
    if (!jpeg || !jpeg.length) return null;
    const nome = `${id}.jpg`;
    try {
      fs.mkdirSync(this.snapDir(), { recursive: true });
      fs.writeFileSync(path.join(this.snapDir(), nome), jpeg);
      return nome;
    } catch (e) {
      this.log('evt', `nao consegui guardar a foto do evento: ${e.message}`);
      return null;
    }
  }

  _marcaPath() { return path.join(this.dir(), 'lidos.json'); }

  snapPath(nome) {
    const base = path.basename(String(nome || ''));
    if (!/^[\w.-]+\.jpg$/.test(base)) return null;
    const fp = path.join(this.snapDir(), base);
    return fs.existsSync(fp) ? fp : null;
  }

  // Eventos mais recentes primeiro. `since` (ms) traz so o que veio depois --
  // e como o painel se mantem atualizado sem baixar a lista toda.
  //
  // `tudo` e a auditoria: sem ele sai so o que passou na triagem, que e o que a
  // aba de alertas mostra.
  list({ since, limit = 100, camId, type, quem, tudo = false } = {}) {
    const visto = this._visto(quem);
    let itens = this.recent;
    if (!tudo) itens = itens.filter(passou);
    if (since) itens = itens.filter(e => e.endT > Number(since));
    if (camId) itens = itens.filter(e => e.camId === camId);
    if (type) itens = itens.filter(e => e.type === type);
    return itens.slice(-Math.max(1, Math.min(500, Number(limit) || 100)))
      .reverse()
      .map(e => Object.assign({}, e, { seen: e.endT <= visto }));
  }

  _visto(quem) {
    const v = this.lidosPor[quem || 'casa'];
    return v === undefined ? this.seenUntil : Number(v) || 0;
  }

  // Marca como lidos ate o evento mais novo da lista recebida (ou ate agora).
  porId(id) { return this.recent.find(e => e.id === id) || null; }

  // Acrescenta dados a um evento ja registrado (ex.: a descricao da IA, que
  // chega segundos depois) e regrava a linha.
  anotar(ev, campos) {
    ev.meta = Object.assign({}, ev.meta, campos);
    this._persistir(ev, true);
    this.emit('update', ev);
  }

  // So vale para quem marcou: cada morador tem os seus lidos.
  markSeen(ids, quem) {
    const alvo = new Set(ids || []);
    let ate = 0;
    for (const e of this.recent) if (alvo.has(e.id) && e.endT > ate) ate = e.endT;
    const k = quem || 'casa';
    const novo = Math.max(this._visto(k), ate || Date.now());
    if (novo === this.lidosPor[k]) return;
    this.lidosPor[k] = novo;
    try {
      fs.mkdirSync(this.dir(), { recursive: true });
      fs.writeFileSync(this._marcaPath(), JSON.stringify({ seenUntil: this.seenUntil, por: this.lidosPor }));
    } catch (_) {}
  }

  // So o que virou alerta: o numero vermelho na aba nao pode contar o que a
  // triagem tirou do caminho.
  unseen(quem) {
    const visto = this._visto(quem);
    return this.recent.filter(e => passou(e) && e.endT > visto).length;
  }

  // Quanto a triagem cortou nas ultimas 24 h, por regra. E o que o painel mostra
  // ao lado de "Tudo" -- "32 filtrados hoje" -- para a auditoria ter um motivo
  // de ser aberta.
  resumoTriagem(agora = Date.now()) {
    const desde = agora - 86400000;
    let alertas = 0, filtrados = 0;
    const porRegra = {};
    for (const e of this.recent) {
      if (e.t < desde) continue;
      if (passou(e)) { alertas++; continue; }
      filtrados++;
      const r = e.triagem.regra || 'outro';
      porRegra[r] = (porRegra[r] || 0) + 1;
    }
    return { alertas, filtrados, porRegra };
  }

  // Apaga arquivos de evento e fotos velhos, junto com a retencao das gravacoes.
  // Os eventos sao minusculos, entao duram mais que o video: da para olhar
  // "quando foi mesmo que sumiu a bicicleta" depois de o video ja ter ido.
  async prune(cfg) {
    const dias = Math.max(1, Number(cfg.eventRetentionDays) || 30);
    const corte = Date.now() - dias * 86400000;
    let arqs = [];
    try { arqs = await fsp.readdir(this.dir()); } catch (_) { return; }
    for (const f of arqs) {
      if (!/^\d{4}-\d\d-\d\d\.jsonl$/.test(f)) continue;
      const dia = new Date(f.slice(0, 10) + 'T23:59:59').getTime();
      if (dia < corte) { try { await fsp.unlink(path.join(this.dir(), f)); } catch (_) {} }
    }
    // fotos: primeiro as vencidas, depois as mais antigas se passar do teto
    let snaps = [];
    try { snaps = await fsp.readdir(this.snapDir()); } catch (_) { return; }
    const vivas = [];
    for (const f of snaps) {
      const fp = path.join(this.snapDir(), f);
      let st; try { st = await fsp.stat(fp); } catch (_) { continue; }
      if (st.mtimeMs < corte) { try { await fsp.unlink(fp); } catch (_) {} continue; }
      vivas.push({ fp, size: st.size, mtime: st.mtimeMs });
    }
    const teto = SNAP_MAX_MB * 1e6;
    let total = vivas.reduce((n, f) => n + f.size, 0);
    if (total <= teto) return;
    vivas.sort((a, b) => a.mtime - b.mtime);
    for (const f of vivas) {
      if (total <= teto * 0.85) break;
      try { await fsp.unlink(f.fp); total -= f.size; } catch (_) {}
    }
  }
}

module.exports = Events;
module.exports.passou = passou;
