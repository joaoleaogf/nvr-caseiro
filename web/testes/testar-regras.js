'use strict';
// Testa as regras da casa, a memoria de objetos parados e o encaixe das duas na
// triagem -- sem camera, sem modelo e sem rede.
//
//   node testes/testar-regras.js
const assert = require('assert');
const regras = require('../lib/regras');
const Parados = require('../lib/parados');
const Triagem = require('../lib/triagem');

let n = 0;
const confere = (nome, fn) => { fn(); n++; console.log('ok  ' + nome); };
const em = (hhmm) => new Date(`2026-12-13T${hhmm}:00`).getTime();
const ev = (extra) => Object.assign({ id: 'e' + Math.random(), type: 'person', camId: 'portao', zone: 'Portão 1',
  t: em('14:00'), score: 0.9, meta: { casaVazia: false, boxes: [{ x: 0, y: 0, w: 0.2, h: 0.6 }] } }, extra);

confere('regra sem tipo ou sem destino e descartada', () => {
  assert.strictEqual(regras.normalizar([{ nome: 'x', tipos: [], destino: 'aviso' }, { tipos: ['person'] },
    { tipos: ['inventado'], destino: 'painel' }, 'lixo', null]).length, 0);
});

confere('normaliza: aviso sem canal vira push; horario invalido some; ids unicos', () => {
  const r = regras.normalizar([
    { id: 'a', tipos: ['person', 'nada'], destino: 'aviso', canais: ['fax'], horario: { de: '25:00', ate: '06:00' } },
    { id: 'a', tipos: ['vehicle'], destino: 'painel', canais: ['push'], casa: 'vazia' }]);
  assert.deepStrictEqual(r[0].tipos, ['person']);
  assert.deepStrictEqual(r[0].canais, ['push']);
  assert.strictEqual(r[0].horario, null);
  assert.deepStrictEqual(r[1].canais, []);
  assert.notStrictEqual(r[0].id, r[1].id);
});

confere('vale a primeira que casa; desligada nao conta', () => {
  const r = regras.normalizar([
    { nome: 'desligada', ligada: false, tipos: ['person'], destino: 'registro' },
    { nome: 'portao', tipos: ['person'], cameras: ['portao'], destino: 'aviso' },
    { nome: 'resto', tipos: ['person'], destino: 'painel' }]);
  assert.strictEqual(regras.decidir(r, ev()).nome, 'portao');
  assert.strictEqual(regras.decidir(r, ev({ camId: 'cozinha' })).nome, 'resto');
  assert.strictEqual(regras.decidir(r, ev({ type: 'vehicle' })), null);
});

confere('zona filtra pelo nome', () => {
  const r = regras.normalizar([{ tipos: ['person'], zonas: ['Garagem'], destino: 'aviso' }]);
  assert.strictEqual(regras.decidir(r, ev()), null);
  assert.ok(regras.decidir(r, ev({ zone: 'Garagem' })));
});

confere('horario que atravessa a meia-noite', () => {
  const h = { de: '22:00', ate: '06:00' };
  assert.ok(regras.noHorario(h, em('23:30')));
  assert.ok(regras.noHorario(h, em('02:00')));
  assert.ok(!regras.noHorario(h, em('06:00')));
  assert.ok(!regras.noHorario(h, em('14:00')));
  assert.ok(regras.noHorario({ de: '08:00', ate: '18:00' }, em('08:00')));
  assert.ok(!regras.noHorario({ de: '08:00', ate: '18:00' }, em('18:00')));
});

confere('casa vazia/ocupada; sem saber, a regra nao casa', () => {
  const r = regras.normalizar([{ tipos: ['person'], casa: 'vazia', destino: 'aviso' }]);
  assert.strictEqual(regras.decidir(r, ev()), null);
  assert.ok(regras.decidir(r, ev({ meta: { casaVazia: true } })));
  assert.strictEqual(regras.decidir(r, ev({ meta: {} })), null);
  assert.strictEqual(regras.decidir(r, ev({ meta: null })), null);
});

confere('parados: a primeira olhada so aprende; carro parado nao repete; carro novo e noticia', () => {
  const p = new Parados();
  const carro = { grupo: 'veiculo', box: { x: 0.1, y: 0.5, w: 0.3, h: 0.2 } };
  const outro = { grupo: 'veiculo', box: { x: 0.6, y: 0.5, w: 0.3, h: 0.2 } };
  assert.strictEqual(p.novos([carro], 0).length, 0);
  assert.strictEqual(p.novos([carro], 3000).length, 0);
  assert.strictEqual(p.novos([{ grupo: 'veiculo', box: { x: 0.12, y: 0.5, w: 0.3, h: 0.2 } }], 6000).length, 0);
  assert.deepStrictEqual(p.novos([carro, outro], 9000), [outro]);
});

confere('parados: sumiu por pouco tempo continua o mesmo; por mais de 30 min volta a ser noticia', () => {
  const p = new Parados();
  const carro = { grupo: 'veiculo', box: { x: 0.1, y: 0.5, w: 0.3, h: 0.2 } };
  p.novos([], 0);
  assert.strictEqual(p.novos([carro], 1000).length, 1);
  assert.strictEqual(p.novos([], 60e3).length, 0);
  assert.strictEqual(p.novos([carro], 10 * 60e3).length, 0);
  assert.strictEqual(p.novos([carro], 45 * 60e3 + 10 * 60e3 + 1).length, 1);
});

confere('parados: animal em cima de carro nao e confundido com o carro', () => {
  const p = new Parados();
  const caixa = { x: 0.1, y: 0.5, w: 0.3, h: 0.2 };
  p.novos([{ grupo: 'veiculo', box: caixa }], 0);
  assert.strictEqual(p.novos([{ grupo: 'veiculo', box: caixa }, { grupo: 'animal', box: caixa }], 3000).length, 1);
});

confere('triagem: veiculo passa pela confianca, mas nao pela regra de "longe"', () => {
  const t = new Triagem(() => ({ triagem: { ligada: true, minScore: 0.75, minAltura: 0.12, maxPorHora: 0 } }));
  const baixo = { boxes: [{ x: 0, y: 0, w: 0.3, h: 0.05 }] };
  assert.strictEqual(t.avaliar(ev({ type: 'vehicle', score: 0.5, meta: baixo })).regra, 'confianca');
  assert.strictEqual(t.avaliar(ev({ type: 'vehicle', score: 0.9, meta: baixo })).passa, true);
  assert.strictEqual(t.avaliar(ev({ type: 'person', score: 0.9, meta: baixo })).regra, 'longe');
});

confere('regras + triagem: registro corta antes, painel/aviso so no que a triagem aprova', () => {
  const t = new Triagem(() => ({ triagem: { ligada: true, minScore: 0.75, minAltura: 0, maxPorHora: 1 } }));
  const r = regras.normalizar([
    { nome: 'Bichos', tipos: ['animal'], destino: 'registro' },
    { nome: 'Carros', tipos: ['vehicle'], destino: 'painel' },
    { nome: 'Gente', tipos: ['person'], destino: 'aviso' }]);
  const bicho = regras.triar(r, t, ev({ type: 'animal' }));
  assert.deepStrictEqual([bicho.passa, bicho.regra], [false, 'regra']);
  assert.strictEqual(t.status().naUltimaHora, 0);              // nao gastou a cota da hora
  assert.strictEqual(regras.triar(r, t, ev({ type: 'vehicle', score: 0.5 })).regra, 'confianca');
  const carro = regras.triar(r, t, ev({ type: 'vehicle' }));
  assert.deepStrictEqual([carro.passa, carro.destino, carro.canais], [true, 'painel', []]);
  const gente = regras.triar(r, t, ev({ camId: 'outra' }));
  assert.deepStrictEqual([gente.passa, gente.destino, gente.canais, gente.porRegra], [true, 'aviso', ['push'], 'Gente']);
  const semRegra = regras.triar(r, t, ev({ type: 'tamper' }));
  assert.deepStrictEqual(semRegra, { passa: true });           // segue o comportamento de sempre
});

confere('no registro de eventos: regra de registro fica fora da lista de alertas e dentro da auditoria', () => {
  const os = require('os'), fs = require('fs'), path = require('path');
  const Events = require('../lib/events');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-regras-'));
  const e = new Events(() => ({ outBase: dir }));
  const t = new Triagem(() => ({ triagem: { ligada: false } }));
  const r = regras.normalizar([{ nome: 'Bichos', tipos: ['animal'], destino: 'registro' }]);
  e.triar = (x) => regras.triar(r, t, x);
  e.add({ type: 'animal', camId: 'portao', text: 'Gato · Portão', score: 0.9 });
  e.add({ type: 'vehicle', camId: 'portao', text: 'Carro · Portão', score: 0.9 });
  assert.deepStrictEqual(e.list().map(x => x.type), ['vehicle']);
  assert.deepStrictEqual(e.list({ tudo: true }).map(x => x.type).sort(), ['animal', 'vehicle']);
  assert.strictEqual(e.resumoTriagem().porRegra.regra, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

console.log(`\n${n} conferencias passaram`);
