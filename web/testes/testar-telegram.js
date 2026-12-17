'use strict';
// Testa o canal do Telegram contra um servidor falso na propria maquina: nada
// sai para a internet e nenhum bot de verdade e usado.
//
//   node testes/testar-telegram.js
//
// Confere o formato do que seria enviado (texto, foto anexada), o que acontece
// quando o Telegram recusa, a lista de conversas e que o token nunca aparece
// nas mensagens de erro.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const Telegram = require('../lib/telegram');
const regras = require('../lib/regras');

const TOKEN = '123456789:AAfalsoFALSOfalsoFALSOfalsoFALSOfalso';
let n = 0;
const feitos = [];
const confere = (nome, fn) => feitos.push([nome, fn]);

// Servidor falso: guarda cada pedido e responde o que o teste mandar.
const pedidos = [];
let resposta = () => ({ status: 200, corpo: { ok: true, result: {} } });
const servidor = http.createServer((req, res) => {
  const partes = [];
  req.on('data', d => partes.push(d));
  req.on('end', () => {
    const p = { url: req.url, tipo: req.headers['content-type'] || '', corpo: Buffer.concat(partes) };
    pedidos.push(p);
    const r = resposta(p);
    res.writeHead(r.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r.corpo));
  });
});

const novo = (cfg, base) => new Telegram(() => ({ telegram: cfg }), () => {}, { base, tempoMs: 2000 });

confere('normalizar: token fora do formato some; conversa so vale com token', () => {
  assert.deepStrictEqual(Telegram.normalizar({ token: 'abc', chatId: '10' }), { token: '', chatId: '' });
  assert.deepStrictEqual(Telegram.normalizar({ token: ` ${TOKEN} `, chatId: ' -1001234 ' }), { token: TOKEN, chatId: '-1001234' });
  assert.deepStrictEqual(Telegram.normalizar({ token: TOKEN, chatId: 'grupo' }), { token: TOKEN, chatId: '' });
  assert.deepStrictEqual(Telegram.normalizar(null), { token: '', chatId: '' });
});

confere('regra aceita o canal telegram, sozinho ou junto do push', () => {
  const r = regras.normalizar([
    { tipos: ['person'], destino: 'aviso', canais: ['telegram'] },
    { tipos: ['vehicle'], destino: 'aviso', canais: ['push', 'telegram', 'fax'] },
    { tipos: ['animal'], destino: 'painel', canais: ['telegram'] }]);
  assert.deepStrictEqual(r[0].canais, ['telegram']);
  assert.deepStrictEqual(r[1].canais, ['push', 'telegram']);
  assert.deepStrictEqual(r[2].canais, []);     // canal so existe em regra de aviso
});

confere('sem token ou sem conversa nao manda nada', async (base) => {
  pedidos.length = 0;
  assert.strictEqual(novo({ token: TOKEN, chatId: '' }, base).ligado(), false);
  assert.deepStrictEqual(await novo({ token: '', chatId: '5' }, base).enviar({ titulo: 'a', corpo: 'b' }), { enviado: false });
  assert.strictEqual(pedidos.length, 0);
});

confere('sem foto vai como mensagem de texto', async (base) => {
  pedidos.length = 0;
  const r = await novo({ token: TOKEN, chatId: '-100500' }, base).enviar({ titulo: 'Portão 1 · casa vazia', corpo: 'Pessoa' });
  assert.strictEqual(r.enviado, true);
  assert.strictEqual(pedidos.length, 1);
  assert.strictEqual(pedidos[0].url, `/bot${TOKEN}/sendMessage`);
  assert.deepStrictEqual(JSON.parse(pedidos[0].corpo.toString('utf8')), { chat_id: '-100500', text: 'Portão 1 · casa vazia\nPessoa' });
});

confere('com foto vai como sendPhoto, com o arquivo inteiro e a legenda', async (base) => {
  pedidos.length = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-tg-'));
  const foto = path.join(dir, 'a.jpg');
  const bytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(5000, 7), Buffer.from([0xff, 0xd9])]);
  fs.writeFileSync(foto, bytes);
  const r = await novo({ token: TOKEN, chatId: '42' }, base).enviar({ titulo: 'Garagem', corpo: 'Carro', foto });
  assert.strictEqual(r.enviado, true);
  assert.strictEqual(pedidos[0].url, `/bot${TOKEN}/sendPhoto`);
  assert.ok(/^multipart\/form-data; boundary=/.test(pedidos[0].tipo));
  assert.ok(pedidos[0].corpo.includes(bytes), 'a foto nao chegou inteira');
  const texto = pedidos[0].corpo.toString('latin1');
  assert.ok(texto.includes('name="chat_id"\r\n\r\n42\r\n'));
  assert.ok(pedidos[0].corpo.includes(Buffer.from('name="caption"\r\n\r\nGaragem\nCarro\r\n', 'utf8')));
  fs.rmSync(dir, { recursive: true, force: true });
});

confere('foto que sumiu do disco nao impede o aviso: vai so o texto', async (base) => {
  pedidos.length = 0;
  const r = await novo({ token: TOKEN, chatId: '42' }, base).enviar({ titulo: 'Garagem', corpo: 'Carro', foto: '/nao/existe.jpg' });
  assert.strictEqual(r.enviado, true);
  assert.strictEqual(pedidos[0].url, `/bot${TOKEN}/sendMessage`);
});

confere('legenda maior que o limite da API e cortada', async (base) => {
  pedidos.length = 0;
  await novo({ token: TOKEN, chatId: '42' }, base).enviar({ titulo: 't', corpo: 'x'.repeat(6000) });
  assert.strictEqual(JSON.parse(pedidos[0].corpo.toString('utf8')).text.length, 4096);
});

confere('recusa do Telegram vira erro legivel, sem lancar e sem vazar o token', async (base) => {
  resposta = () => ({ status: 403, corpo: { ok: false, description: 'Forbidden: bot was kicked from the group chat' } });
  const linhas = [];
  const t = new Telegram(() => ({ telegram: { token: TOKEN, chatId: '42' } }), (tag, msg) => linhas.push(msg), { base, tempoMs: 2000 });
  const r = await t.enviar({ titulo: 'a', corpo: 'b' });
  assert.strictEqual(r.enviado, false);
  assert.ok(/403.*kicked/.test(r.erro));
  assert.strictEqual(t.status().erro, r.erro);
  assert.ok(![r.erro, ...linhas].some(s => s.includes(TOKEN) || s.includes('AAfalso')), 'o token apareceu numa mensagem');
  resposta = () => ({ status: 200, corpo: { ok: true, result: {} } });
  await t.enviar({ titulo: 'a', corpo: 'b' });
  assert.strictEqual(t.status().erro, null);     // envio bom limpa o erro antigo
  assert.ok(t.status().ultimoEnvio > 0);
});

confere('servidor fora do ar: erro sem token, sem lancar', async () => {
  const t = novo({ token: TOKEN, chatId: '42' }, 'http://127.0.0.1:9');   // porta de descarte: recusa
  const r = await t.enviar({ titulo: 'a', corpo: 'b' });
  assert.strictEqual(r.enviado, false);
  assert.ok(r.erro && !r.erro.includes('AAfalso'));
});

confere('conversas: uma linha por conversa, com nome de grupo ou de pessoa', async (base) => {
  resposta = (p) => p.url.endsWith('/getMe')
    ? { status: 200, corpo: { ok: true, result: { first_name: 'Casa', username: 'casa_bot' } } }
    : { status: 200, corpo: { ok: true, result: [
      { message: { chat: { id: 111, type: 'private', first_name: 'Ana', last_name: 'Lima' } } },
      { message: { chat: { id: 111, type: 'private', first_name: 'Ana', last_name: 'Lima' } } },
      { my_chat_member: { chat: { id: -100777, type: 'supergroup', title: 'Casa' } } },
      { edited_message: { chat: { id: 5 } } }] } };
  const t = novo({ token: TOKEN, chatId: '' }, base);
  assert.deepStrictEqual(await t.bot(), { nome: 'Casa', usuario: 'casa_bot' });
  assert.deepStrictEqual(await t.conversas(), [
    { id: '111', nome: 'Ana Lima', tipo: 'pessoa' }, { id: '-100777', nome: 'Casa', tipo: 'grupo' }]);
  resposta = () => ({ status: 200, corpo: { ok: true, result: {} } });
});

servidor.listen(0, '127.0.0.1', async () => {
  const base = `http://127.0.0.1:${servidor.address().port}`;
  let falhou = false;
  for (const [nome, fn] of feitos) {
    try { await fn(base); n++; console.log('ok  ' + nome); }
    catch (e) { falhou = true; console.log('FALHOU  ' + nome + '\n' + (e.stack || e)); }
  }
  servidor.close();
  console.log(`\n${n} de ${feitos.length} conferencias passaram`);
  if (falhou) process.exitCode = 1;
});
