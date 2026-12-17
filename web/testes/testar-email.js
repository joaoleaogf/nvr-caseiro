'use strict';
// Testa o canal de e-mail contra um servidor SMTP falso na propria maquina:
// nada sai para a internet e nenhuma conta de verdade e usada.
//
//   node testes/testar-email.js
//
// Confere a conversa SMTP (AUTH PLAIN e LOGIN, STARTTLS e SSL com certificado
// gerado na hora pelo openssl), o formato da mensagem (assunto com acento, foto
// anexada), o teto por hora, o que acontece quando o servidor recusa e que a
// senha nunca aparece nas mensagens de erro.
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const tls = require('tls');
const Email = require('../lib/email');
const regras = require('../lib/regras');

const SENHA = 'segredoFALSO123';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-email-'));
let n = 0;
const feitos = [];
const confere = (nome, fn) => feitos.push([nome, fn]);

// ---- servidor SMTP falso ---------------------------------------------------------
// opcoes: auth ('PLAIN LOGIN' | 'LOGIN'), starttls (contexto TLS), ssl (contexto
// TLS na conexao), recusar ({ comando: 'RCPT', codigo: 550 })
function servidorFalso(op = {}) {
  const sessoes = [];
  const atender = (sock) => {
    const s = { comandos: [], dados: '', auth: null };
    sessoes.push(s);
    let buf = '', emDados = false, loginPasso = 0, usuario = '';
    let atual = sock;                      // troca para o TLS depois do STARTTLS
    const diz = (l) => atual.write(l + '\r\n');
    const ehlo = (seguro) => {
      const linhas = ['250-falso.local'];
      if (op.starttls && !seguro) linhas.push('250-STARTTLS');
      linhas.push(`250 AUTH ${op.auth || 'PLAIN LOGIN'}`);
      diz(linhas.join('\r\n'));
    };
    let seguro = !!op.ssl;
    const ligar = (k) => {
      k.on('data', (d) => {
        buf += d.toString('utf8');
        let i;
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const linha = buf.slice(0, i); buf = buf.slice(i + 2);
          if (emDados) {
            if (linha === '.') { emDados = false; diz('250 2.0.0 aceito'); } else s.dados += linha + '\r\n';
            continue;
          }
          s.comandos.push(linha);
          const verbo = linha.split(' ')[0].toUpperCase();
          if (op.recusar && op.recusar.comando === verbo) { diz(`${op.recusar.codigo} 5.7.0 recusado de proposito`); continue; }
          if (loginPasso === 1) { usuario = Buffer.from(linha, 'base64').toString(); loginPasso = 2; diz('334 UGFzc3dvcmQ6'); continue; }
          if (loginPasso === 2) {
            loginPasso = 0;
            s.auth = { tipo: 'LOGIN', usuario, senha: Buffer.from(linha, 'base64').toString() };
            diz(s.auth.senha === SENHA ? '235 ok' : '535 5.7.8 credenciais invalidas');
            continue;
          }
          if (verbo === 'EHLO') ehlo(seguro);
          else if (verbo === 'STARTTLS') {
            diz('220 vai');
            k.removeAllListeners('data');
            const t = new tls.TLSSocket(k, { isServer: true, secureContext: tls.createSecureContext(op.starttls) });
            seguro = true; s.tls = true; atual = t;
            ligar(t);
            return;
          } else if (verbo === 'AUTH' && /^AUTH PLAIN /i.test(linha)) {
            const [, u, p] = Buffer.from(linha.slice(11), 'base64').toString().split('\0');
            s.auth = { tipo: 'PLAIN', usuario: u, senha: p };
            diz(p === SENHA ? '235 ok' : '535 5.7.8 credenciais invalidas');
          } else if (verbo === 'AUTH' && /^AUTH LOGIN$/i.test(linha)) { loginPasso = 1; diz('334 VXNlcm5hbWU6'); }
          else if (verbo === 'MAIL' || verbo === 'RCPT') diz('250 ok');
          else if (verbo === 'DATA') { emDados = true; diz('354 manda'); }
          else if (verbo === 'QUIT') { diz('221 tchau'); k.end(); }
          else diz('500 nao entendi');
        }
      });
      k.on('error', () => {});
    };
    ligar(sock);
    diz('220 falso.local ESMTP');
  };
  const srv = op.ssl ? tls.createServer(op.ssl, atender) : net.createServer(atender);
  return new Promise(res => srv.listen(0, '127.0.0.1', () => res({ porta: srv.address().port, sessoes, fechar: () => srv.close() })));
}

const conta = (porta, extra = {}) => Object.assign({
  host: '127.0.0.1', porta, seguranca: 'starttls', usuario: 'casa@exemplo.com', senha: SENHA,
  de: 'casa@exemplo.com', para: ['ana@exemplo.com', 'beto@exemplo.com']
}, extra);
const novo = (cfg, op = {}) => new Email(() => ({ email: cfg }), op.log || (() => {}), Object.assign({ tempoMs: 3000, semTls: true }, op));

// decodifica as partes base64 de uma mensagem simples (para conferir o texto)
const partes64 = (dados) => dados.split(/\r\n\r\n/).slice(1).map(b => b.split('\r\n--')[0].replace(/\r\n/g, ''))
  .filter(b => /^[A-Za-z0-9+/=]+$/.test(b) && b.length).map(b => Buffer.from(b, 'base64'));

// ---- conferencias ----------------------------------------------------------------

confere('normalizar: so guarda o que tem formato; senha de app perde os espacos', () => {
  const e = Email.normalizar({ host: ' SMTP.Gmail.com ', porta: '465', seguranca: 'ssl', usuario: ' eu@gmail.com ',
    senha: 'abcd efgh ijkl mnop', de: 'eu@gmail.com', para: 'a@x.com, b@y.com; lixo ,a@x.com' });
  assert.deepStrictEqual(e, { host: 'smtp.gmail.com', porta: 465, seguranca: 'ssl', usuario: 'eu@gmail.com',
    senha: 'abcdefghijklmnop', de: 'eu@gmail.com', para: ['a@x.com', 'b@y.com'] });
  assert.strictEqual(Email.normalizar({ senha: 'minha senha boa' }).senha, 'minha senha boa');
  assert.strictEqual(Email.normalizar({ seguranca: 'nenhuma' }).seguranca, 'ssl');   // sem TLS nao existe
  assert.deepStrictEqual(Email.normalizar(null).para, []);
});

confere('regra aceita o canal email junto dos outros', () => {
  const r = regras.normalizar([{ tipos: ['person'], destino: 'aviso', canais: ['email', 'telegram', 'fax'] }]);
  assert.deepStrictEqual(r[0].canais, ['email', 'telegram']);
});

confere('sem senha ou sem destinatario nao conecta', async () => {
  const s = await servidorFalso();
  assert.strictEqual(novo(conta(s.porta, { senha: '' })).ligado(), false);
  assert.deepStrictEqual(await novo(conta(s.porta, { para: [] })).enviar({ titulo: 'a', corpo: 'b' }), { enviado: false });
  assert.strictEqual(s.sessoes.length, 0);
  s.fechar();
});

confere('sem foto: AUTH PLAIN, um RCPT por pessoa, assunto com acento', async () => {
  const s = await servidorFalso();
  const r = await novo(conta(s.porta)).enviar({ titulo: 'Portão 1 · casa vazia', corpo: 'Pessoa na garagem' });
  assert.deepStrictEqual(r, { enviado: true });
  const x = s.sessoes[0];
  assert.deepStrictEqual(x.auth, { tipo: 'PLAIN', usuario: 'casa@exemplo.com', senha: SENHA });
  assert.deepStrictEqual(x.comandos.filter(c => /^(MAIL|RCPT)/.test(c)),
    ['MAIL FROM:<casa@exemplo.com>', 'RCPT TO:<ana@exemplo.com>', 'RCPT TO:<beto@exemplo.com>']);
  const assunto = /^Subject: =\?UTF-8\?B\?([^?]+)\?=/m.exec(x.dados);
  assert.ok(assunto, 'assunto sem codificacao');
  assert.strictEqual(Buffer.from(assunto[1], 'base64').toString(), 'Portão 1 · casa vazia');
  assert.ok(/^To: ana@exemplo.com, beto@exemplo.com$/m.test(x.dados));
  assert.ok(partes64(x.dados).some(b => b.toString().includes('Pessoa na garagem')));
  assert.strictEqual(x.comandos[x.comandos.length - 1], 'QUIT');
  s.fechar();
});

confere('com foto: vai anexada inteira; servidor so com LOGIN tambem serve', async () => {
  const s = await servidorFalso({ auth: 'LOGIN' });
  const foto = path.join(dir, 'a.jpg');
  const bytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20000, 7), Buffer.from([0xff, 0xd9])]);
  fs.writeFileSync(foto, bytes);
  const r = await novo(conta(s.porta)).enviar({ titulo: 'Garagem', corpo: 'Carro', foto });
  assert.strictEqual(r.enviado, true);
  const x = s.sessoes[0];
  assert.strictEqual(x.auth.tipo, 'LOGIN');
  assert.ok(/Content-Type: multipart\/mixed/.test(x.dados));
  assert.ok(/Content-Disposition: attachment; filename="alerta.jpg"/.test(x.dados));
  assert.ok(partes64(x.dados).some(b => b.equals(bytes)), 'a foto nao chegou inteira');
  assert.ok(x.dados.split('\r\n').every(l => l.length <= 998), 'linha acima do limite do SMTP');
  s.fechar();
});

confere('foto que sumiu do disco nao impede o aviso: vai so o texto', async () => {
  const s = await servidorFalso();
  const r = await novo(conta(s.porta)).enviar({ titulo: 'Garagem', corpo: 'Carro', foto: '/nao/existe.jpg' });
  assert.strictEqual(r.enviado, true);
  assert.ok(!/multipart/.test(s.sessoes[0].dados));
  s.fechar();
});

confere('senha errada vira erro legivel, sem lancar e sem vazar a senha', async () => {
  const s = await servidorFalso();
  const linhas = [];
  const e = novo(conta(s.porta, { senha: 'outraSENHAerrada' }), { log: (t, m) => linhas.push(m) });
  const r = await e.enviar({ titulo: 'a', corpo: 'b' });
  assert.strictEqual(r.enviado, false);
  assert.ok(/senha.*535/.test(r.erro), r.erro);
  assert.strictEqual(e.status().erro, r.erro);
  const b64 = Buffer.from('\0casa@exemplo.com\0outraSENHAerrada').toString('base64');
  assert.ok(![r.erro, ...linhas].some(m => m.includes('outraSENHA') || m.includes(b64)), 'a senha apareceu numa mensagem');
  s.fechar();
});

confere('destinatario recusado: erro diz qual, e o envio seguinte limpa o erro', async () => {
  const ruim = await servidorFalso({ recusar: { comando: 'RCPT', codigo: 550 } });
  const cfg = conta(ruim.porta);
  const e = novo(cfg);
  const r = await e.enviar({ titulo: 'a', corpo: 'b' });
  assert.ok(/ana@exemplo.com.*550/.test(r.erro), r.erro);
  ruim.fechar();
  const bom = await servidorFalso();
  cfg.porta = bom.porta;
  assert.strictEqual((await e.enviar({ titulo: 'a', corpo: 'b' })).enviado, true);
  assert.strictEqual(e.status().erro, null);
  assert.ok(e.status().ultimoEnvio > 0);
  bom.fechar();
});

confere('servidor fora do ar: erro, sem lancar', async () => {
  const r = await novo(conta(9)).enviar({ titulo: 'a', corpo: 'b' });   // porta de descarte: recusa
  assert.strictEqual(r.enviado, false);
  assert.ok(/sem conex/.test(r.erro), r.erro);
});

confere('teto por hora: passou, nao conecta e conta os barrados; o teste ignora o teto', async () => {
  const s = await servidorFalso();
  const e = novo(conta(s.porta), { tetoHora: 2 });
  for (let i = 0; i < 2; i++) assert.strictEqual((await e.enviar({ titulo: 'a', corpo: 'b' })).enviado, true);
  const r = await e.enviar({ titulo: 'a', corpo: 'b' });
  assert.strictEqual(r.enviado, false);
  assert.strictEqual(e.status().barrados, 1);
  assert.strictEqual(s.sessoes.length, 2);
  assert.strictEqual((await e.enviar({ titulo: 'teste', corpo: 'b' }, { ignorarTeto: true })).enviado, true);
  s.fechar();
});

// TLS de verdade (STARTTLS na 587 e SSL na 465), com certificado feito na hora.
let ctxTls = null;
try {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
  ctxTls = { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) };
} catch (_) { console.log('(sem openssl: pulando as conferencias com TLS)'); }

if (ctxTls) {
  const confia = { ca: ctxTls.cert, servername: 'localhost', checkServerIdentity: () => undefined };
  confere('STARTTLS: autentica so depois do TLS', async () => {
    const s = await servidorFalso({ starttls: ctxTls });
    const r = await novo(conta(s.porta), { semTls: false, tlsOpcoes: confia }).enviar({ titulo: 'a', corpo: 'b' });
    assert.deepStrictEqual(r, { enviado: true });
    const x = s.sessoes[0];
    assert.ok(x.tls);
    assert.ok(x.comandos.indexOf('STARTTLS') < x.comandos.findIndex(c => c.startsWith('AUTH')));
    s.fechar();
  });
  confere('STARTTLS exigido: servidor que nao oferece nao recebe a senha', async () => {
    const s = await servidorFalso();
    const r = await novo(conta(s.porta), { semTls: false, tlsOpcoes: confia }).enviar({ titulo: 'a', corpo: 'b' });
    assert.ok(/STARTTLS/.test(r.erro), r.erro);
    assert.ok(!s.sessoes[0].comandos.some(c => c.startsWith('AUTH')));
    s.fechar();
  });
  confere('SSL direto (porta 465)', async () => {
    const s = await servidorFalso({ ssl: ctxTls });
    const r = await novo(conta(s.porta, { seguranca: 'ssl' }), { semTls: false, tlsOpcoes: confia }).enviar({ titulo: 'a', corpo: 'b' });
    assert.deepStrictEqual(r, { enviado: true });
    s.fechar();
  });
  confere('certificado que nao confere: recusa antes de mandar a senha', async () => {
    const s = await servidorFalso({ ssl: ctxTls });
    const r = await novo(conta(s.porta, { seguranca: 'ssl' }), { semTls: false }).enviar({ titulo: 'a', corpo: 'b' });
    assert.strictEqual(r.enviado, false);
    assert.strictEqual(s.sessoes.every(x => !x.auth), true);
    s.fechar();
  });
}

(async () => {
  let falhou = false;
  for (const [nome, fn] of feitos) {
    try { await fn(); n++; console.log('ok  ' + nome); }
    catch (e) { falhou = true; console.log('FALHOU  ' + nome + '\n' + (e.stack || e)); }
  }
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${n} de ${feitos.length} conferencias passaram`);
  // conexoes que o servidor falso deixou abertas nao seguram o processo
  process.exit(falhou ? 1 : 0);
})();
