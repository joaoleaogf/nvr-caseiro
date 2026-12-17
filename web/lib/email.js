'use strict';
// Aviso por e-mail: mais um canal para as regras da casa, ao lado do push e do
// Telegram.
//
// Serve para quem nao usa o app do painel nem o Telegram, e para guardar o
// historico dos avisos numa caixa de entrada. O gravador fala SMTP direto (TLS
// do Node, sem biblioteca) com o servidor da conta escolhida: Gmail ou Outlook
// com "senha de app", ou o SMTP de qualquer provedor. O que sai de casa e o
// TEXTO do alerta e a FOTO dele, anexada -- nunca o video nem o ao vivo.
//
// O e-mail so entra por regra ("aviso" com o canal marcado), como o Telegram.
// A senha fica no nvr.config.json e nunca volta para o navegador.
//
// Provedor de e-mail bloqueia conta que dispara demais, entao ha um teto por
// hora: passou dele, o aviso nao sai por e-mail (os outros canais seguem) e o
// painel mostra quantos ficaram de fora.
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const tls = require('tls');

const TEMPO_MS = 20000;
const TETO_HORA = 30;
const MAX_PARA = 5;
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const HOST = /^[a-z0-9.-]{1,253}$/i;
const SEGURANCAS = ['ssl', 'starttls'];

// Os mais comuns, para o painel preencher servidor e porta sozinho.
const PROVEDORES = {
  gmail: { host: 'smtp.gmail.com', porta: 465, seguranca: 'ssl' },
  outlook: { host: 'smtp-mail.outlook.com', porta: 587, seguranca: 'starttls' }
};

class Email {
  // `semTls` so existe para o teste com servidor falso local: na configuracao
  // de verdade nao ha como desligar o TLS (a senha iria aberta pela rede).
  constructor(getConfig, log, { tempoMs = TEMPO_MS, tetoHora = TETO_HORA, semTls = false, tlsOpcoes = {} } = {}) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.tempoMs = tempoMs;
    this.tetoHora = tetoHora;
    this.semTls = semTls;
    this.tlsOpcoes = tlsOpcoes;
    this.ultimoErro = null;
    this.ultimoEnvio = null;
    this.envios = [];        // horarios dos envios da ultima hora (teto)
    this.barrados = 0;       // quantos passaram do teto desde que o servidor subiu
  }

  _cfg() { return this.getConfig().email || {}; }

  ligado() {
    const e = this._cfg();
    return !!(e.host && e.usuario && e.senha && e.para && e.para.length);
  }

  status() {
    const e = this._cfg();
    return { temSenha: !!e.senha, ultimoEnvio: this.ultimoEnvio, erro: this.ultimoErro, barrados: this.barrados, tetoHora: this.tetoHora };
  }

  // Manda um alerta: texto e, se houver, a foto anexada. Nunca lanca: aviso
  // que falhou nao pode derrubar quem chamou.
  async enviar({ titulo, corpo, foto }, { ignorarTeto = false } = {}) {
    if (!this.ligado()) return { enviado: false };
    const agora = Date.now();
    this.envios = this.envios.filter(t => agora - t < 3600e3);
    if (!ignorarTeto && this.envios.length >= this.tetoHora) {
      this.barrados++;
      return { enviado: false, erro: `mais de ${this.tetoHora} e-mails na última hora` };
    }
    const e = this._cfg();
    let imagem = null;
    if (foto) { try { imagem = fs.readFileSync(foto); } catch (_) { imagem = null; } }
    try {
      const mensagem = montarMensagem({ de: e.de || e.usuario, para: e.para, titulo, corpo, imagem });
      await this._sessao(e, mensagem);
      this.envios.push(agora);
      this.ultimoErro = null;
      this.ultimoEnvio = Date.now();
      return { enviado: true };
    } catch (err) {
      this.ultimoErro = err.message;
      this.log('email', `falha ao avisar: ${err.message}`);
      return { enviado: false, erro: err.message };
    }
  }

  // Uma conversa SMTP inteira: conecta, (STARTTLS), autentica, entrega, sai.
  // Nenhuma mensagem de erro daqui cita a senha nem o que foi mandado no AUTH.
  _sessao(e, mensagem) {
    return new Promise((resolve, reject) => {
      let sock;
      let buf = '';
      let esperando = null;       // { resolve, reject } da resposta da vez
      let acabou = false;
      let entregue = false;       // depois do 250 do DATA, o resto (QUIT) nao e falha
      const fim = (err) => {
        if (acabou) return;
        acabou = true;
        try { sock.destroy(); } catch (_) { /* ja fechado */ }
        if (err && !entregue) reject(err); else resolve();
      };
      const ligarLeitura = (s) => {
        s.setTimeout(this.tempoMs, () => fim(new Error('o servidor de e-mail não respondeu a tempo')));
        s.on('data', (d) => {
          buf += d.toString('utf8');
          // resposta pode ter varias linhas ("250-..."); acaba na "250 ..."
          const linhas = buf.split('\r\n');
          for (let i = 0; i < linhas.length - 1; i++) {
            const m = /^(\d{3})([ -])(.*)$/.exec(linhas[i]);
            if (m && m[2] === ' ') {
              const resposta = { codigo: +m[1], texto: linhas.slice(0, i + 1).map(l => l.slice(4)).join('\n') };
              buf = linhas.slice(i + 1).join('\r\n');
              const w = esperando; esperando = null;
              if (w) w.resolve(resposta);
              return;
            }
          }
        });
        s.on('error', (err) => fim(new Error(err.code ? `sem conexão com o servidor de e-mail (${err.code})` : err.message)));
        s.on('close', () => fim(new Error('o servidor de e-mail fechou a conexão')));
      };
      const ler = () => new Promise((res, rej) => { esperando = { resolve: res, reject: rej }; });
      // comando -> resposta; `oculto` troca o comando por "AUTH" no erro
      const cmd = async (linha, aceita, oculto) => {
        sock.write(linha + '\r\n');
        const r = await ler();
        if (!aceita.includes(r.codigo)) {
          throw new Error(`servidor de e-mail recusou ${oculto || linha.split(' ')[0]}: ${r.codigo} ${r.texto.split('\n')[0].slice(0, 160)}`);
        }
        return r;
      };

      const fluxo = async () => {
        const saudacao = await ler();
        if (saudacao.codigo !== 220) throw new Error(`servidor de e-mail não aceitou a conexão: ${saudacao.codigo}`);
        const nome = String(os.hostname() || 'nvr').replace(/[^\w.-]/g, '') || 'nvr';
        let ehlo = await cmd(`EHLO ${nome}`, [250]);
        if (e.seguranca === 'starttls' && !this.semTls) {
          if (!/STARTTLS/i.test(ehlo.texto)) throw new Error('o servidor não oferece STARTTLS nessa porta');
          await cmd('STARTTLS', [220]);
          sock.removeAllListeners('data'); sock.removeAllListeners('error'); sock.removeAllListeners('close');
          sock.setTimeout(0);
          sock = await new Promise((res, rej) => {
            const t = tls.connect(Object.assign({ socket: sock, servername: net.isIP(e.host) ? undefined : e.host }, this.tlsOpcoes), () => res(t));
            t.once('error', rej);
          });
          ligarLeitura(sock);
          ehlo = await cmd(`EHLO ${nome}`, [250]);
        }
        const auth = (/^AUTH[ =](.*)$/im.exec(ehlo.texto) || [])[1] || '';
        const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
        if (/\bPLAIN\b/i.test(auth) || !/\bLOGIN\b/i.test(auth)) {
          await cmd(`AUTH PLAIN ${b64(`\0${e.usuario}\0${e.senha}`)}`, [235], 'o usuário ou a senha (AUTH)');
        } else {
          await cmd('AUTH LOGIN', [334], 'AUTH');
          await cmd(b64(e.usuario), [334], 'o usuário (AUTH)');
          await cmd(b64(e.senha), [235], 'a senha (AUTH)');
        }
        await cmd(`MAIL FROM:<${e.de || e.usuario}>`, [250]);
        for (const p of e.para) await cmd(`RCPT TO:<${p}>`, [250, 251], `o destinatário ${p}`);
        await cmd('DATA', [354]);
        await cmd(mensagem + '\r\n.', [250], 'a mensagem');
        entregue = true;
        // despedida educada, sem esperar muito: o e-mail ja foi aceito
        sock.write('QUIT\r\n');
        await Promise.race([ler(), new Promise(r => setTimeout(r, 2000))]);
      };

      const comecar = () => { ligarLeitura(sock); fluxo().then(() => fim(), fim); };
      const porta = e.porta || (e.seguranca === 'ssl' ? 465 : 587);
      if (e.seguranca === 'ssl' && !this.semTls) {
        sock = tls.connect(Object.assign({ host: e.host, port: porta, servername: net.isIP(e.host) ? undefined : e.host }, this.tlsOpcoes), comecar);
        sock.once('error', (err) => fim(new Error(err.code ? `sem conexão com o servidor de e-mail (${err.code})` : err.message)));
      } else {
        sock = net.connect({ host: e.host, port: porta }, comecar);
        sock.once('error', (err) => fim(new Error(err.code ? `sem conexão com o servidor de e-mail (${err.code})` : err.message)));
      }
    });
  }
}

// ---- a mensagem ---------------------------------------------------------------

// Assunto com acento: RFC 2047 em UTF-8.
const cabecalho = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const em76 = (b64) => b64.replace(/.{1,76}/g, '$&\r\n').trimEnd();

function montarMensagem({ de, para, titulo, corpo, imagem, data = new Date() }) {
  const borda = 'nvr' + crypto.randomBytes(12).toString('hex');
  const dominio = String(de).split('@')[1] || 'nvr.local';
  const texto = [corpo || '', '', '— gravador de casa'].join('\r\n');
  const linhas = [
    `From: ${cabecalho('NVR de casa')} <${de}>`,
    `To: ${para.join(', ')}`,
    `Subject: ${cabecalho(titulo || 'Aviso de casa')}`,
    `Date: ${data.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomBytes(16).toString('hex')}@${dominio}>`,
    'MIME-Version: 1.0'
  ];
  const parteTexto = ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    em76(Buffer.from(texto, 'utf8').toString('base64'))];
  if (imagem) {
    linhas.push(`Content-Type: multipart/mixed; boundary="${borda}"`, '',
      `--${borda}`, ...parteTexto,
      `--${borda}`, 'Content-Type: image/jpeg; name="alerta.jpg"', 'Content-Transfer-Encoding: base64',
      'Content-Disposition: attachment; filename="alerta.jpg"', '', em76(imagem.toString('base64')),
      `--${borda}--`);
  } else {
    linhas.push(...parteTexto);
  }
  // base64 nunca comeca linha com ".", mas os cabecalhos podem: dot-stuffing
  return linhas.join('\r\n').split('\r\n').map(l => (l.startsWith('.') ? '.' + l : l)).join('\r\n');
}

// ---- o que pode ir para o nvr.config.json -------------------------------------
// Campo fora do formato vira vazio: um endereco digitado pela metade nao pode
// ficar "salvo" e falhar calado depois.
function normalizar(e) {
  e = e && typeof e === 'object' ? e : {};
  const host = HOST.test(String(e.host || '').trim()) ? String(e.host).trim().toLowerCase() : '';
  const porta = Number.isInteger(+e.porta) && +e.porta > 0 && +e.porta < 65536 ? +e.porta : 0;
  const seguranca = SEGURANCAS.includes(e.seguranca) ? e.seguranca : 'ssl';
  const usuario = String(e.usuario || '').trim().slice(0, 200);
  // senha de app do Google aparece em 4 blocos com espaco ("abcd efgh ijkl mnop");
  // qualquer outra senha fica como foi digitada
  let senha = String(e.senha || '').slice(0, 200);
  if (/^\s*([a-z]{4}\s+){3}[a-z]{4}\s*$/i.test(senha)) senha = senha.replace(/\s+/g, '');
  const de = EMAIL.test(String(e.de || '').trim()) ? String(e.de).trim() : '';
  const para = [...new Set((Array.isArray(e.para) ? e.para : String(e.para || '').split(/[\s,;]+/))
    .map(x => String(x).trim()).filter(x => EMAIL.test(x)))].slice(0, MAX_PARA);
  return { host, porta, seguranca, usuario, senha, de, para };
}

module.exports = Email;
module.exports.normalizar = normalizar;
module.exports.montarMensagem = montarMensagem;
module.exports.PROVEDORES = PROVEDORES;
