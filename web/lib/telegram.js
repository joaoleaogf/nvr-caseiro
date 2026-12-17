'use strict';
// Aviso por Telegram: mais um canal para as regras da casa, alem do push.
//
// Serve para o que o push do painel nao alcanca: um grupo da casa (todo mundo
// recebe sem instalar nada) e um aparelho onde o app do painel nao foi
// instalado. O gravador fala direto com a API de bots (HTTPS de saida, sem
// porta aberta e sem biblioteca); o que sai de casa e o TEXTO do alerta e a
// FOTO dele -- nunca o video nem o ao vivo.
//
// Para ligar: criar um bot no @BotFather, colar o token em Ajustes -> Avisos,
// mandar /start para o bot (ou coloca-lo no grupo) e escolher a conversa.
// O token fica no nvr.config.json e nunca volta para o navegador.
//
// O Telegram so entra por regra ("aviso" com o canal marcado): sem regra, os
// avisos continuam saindo so pelo push, como sempre.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { URL } = require('url');

const BASE = 'https://api.telegram.org';
const TEMPO_MS = 15000;
const MAX_LEGENDA = 1024;     // limites da API: legenda de foto e texto de mensagem
const MAX_TEXTO = 4096;
const TOKEN = /^\d{5,}:[\w-]{30,}$/;

const cortar = (s, max) => (s.length > max ? s.slice(0, max - 1) + '…' : s);

class Telegram {
  constructor(getConfig, log, { base = BASE, tempoMs = TEMPO_MS } = {}) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.base = base;
    this.tempoMs = tempoMs;
    this.ultimoErro = null;
    this.ultimoEnvio = null;
  }

  _cfg() { return this.getConfig().telegram || {}; }

  ligado() {
    const t = this._cfg();
    return !!(t.token && t.chatId);
  }

  status() {
    const t = this._cfg();
    return { temToken: !!t.token, chatId: t.chatId || '', ultimoEnvio: this.ultimoEnvio, erro: this.ultimoErro };
  }

  // Manda um alerta: foto com legenda quando ha foto, texto puro quando nao.
  // Nunca lanca: aviso que falhou nao pode derrubar quem chamou.
  async enviar({ titulo, corpo, foto }) {
    if (!this.ligado()) return { enviado: false };
    const { token, chatId } = this._cfg();
    const texto = [titulo, corpo].filter(Boolean).join('\n');
    try {
      let imagem = null;
      if (foto) { try { imagem = fs.readFileSync(foto); } catch (_) { imagem = null; } }
      if (imagem) {
        await this._chamar(token, 'sendPhoto', multipart({ chat_id: chatId, caption: cortar(texto, MAX_LEGENDA) }, 'photo', imagem));
      } else {
        await this._chamar(token, 'sendMessage', json({ chat_id: chatId, text: cortar(texto, MAX_TEXTO) }));
      }
      this.ultimoErro = null;
      this.ultimoEnvio = Date.now();
      return { enviado: true };
    } catch (e) {
      this.ultimoErro = e.message;
      this.log('telegram', `falha ao avisar: ${e.message}`);
      return { enviado: false, erro: e.message };
    }
  }

  // Nome do bot dono do token: e como o painel confirma que o token presta.
  async bot(token) {
    const r = await this._chamar(token || this._cfg().token, 'getMe', null);
    return { nome: r.first_name || '', usuario: r.username || '' };
  }

  // Conversas que falaram com o bot ha pouco (quem mandou /start, grupo onde
  // ele entrou). E assim que se descobre o "chat id" sem pedir a ninguem para
  // cacar numero: o dono escolhe pelo nome.
  async conversas(token) {
    const r = await this._chamar(token || this._cfg().token, 'getUpdates',
      json({ timeout: 0, allowed_updates: ['message', 'my_chat_member', 'channel_post'] }));
    const vistas = new Map();
    for (const u of Array.isArray(r) ? r : []) {
      const m = u.message || u.channel_post || u.my_chat_member;
      const c = m && m.chat;
      if (!c || c.id == null) continue;
      const nome = c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username || String(c.id);
      vistas.set(String(c.id), { id: String(c.id), nome, tipo: c.type === 'private' ? 'pessoa' : 'grupo' });
    }
    return [...vistas.values()];
  }

  // POST na API. O token vai no caminho da URL, entao NENHUMA mensagem de erro
  // daqui pode citar a URL: elas acabam no registro do painel.
  _chamar(token, metodo, corpo) {
    return new Promise((resolve, reject) => {
      if (!TOKEN.test(String(token || ''))) return reject(new Error('token do bot ausente ou fora do formato'));
      const alvo = new URL(`${this.base}/bot${token}/${metodo}`);
      const lib = alvo.protocol === 'http:' ? http : https;
      const req = lib.request({
        host: alvo.hostname, port: alvo.port || undefined, path: alvo.pathname, method: 'POST', timeout: this.tempoMs,
        headers: corpo ? { 'Content-Type': corpo.tipo, 'Content-Length': corpo.dados.length } : {}
      }, (r) => {
        const partes = [];
        r.on('data', d => partes.push(d));
        r.on('end', () => {
          let resp = null;
          try { resp = JSON.parse(Buffer.concat(partes).toString('utf8')); } catch (_) { /* cai no erro abaixo */ }
          if (resp && resp.ok) return resolve(resp.result);
          reject(new Error(`Telegram respondeu ${r.statusCode}` + (resp && resp.description ? `: ${resp.description}` : '')));
        });
      });
      req.on('timeout', () => req.destroy(new Error('Telegram nao respondeu a tempo')));
      req.on('error', (e) => reject(new Error(e.code ? `sem conexao com o Telegram (${e.code})` : e.message)));
      req.end(corpo ? corpo.dados : undefined);
    });
  }
}

function json(obj) {
  return { tipo: 'application/json', dados: Buffer.from(JSON.stringify(obj), 'utf8') };
}

// multipart/form-data na mao: campos de texto + um arquivo JPEG.
function multipart(campos, nomeArquivo, arquivo) {
  const borda = '----nvr' + crypto.randomBytes(12).toString('hex');
  const partes = [];
  for (const [k, v] of Object.entries(campos)) {
    partes.push(Buffer.from(`--${borda}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`, 'utf8'));
  }
  partes.push(Buffer.from(`--${borda}\r\nContent-Disposition: form-data; name="${nomeArquivo}"; filename="alerta.jpg"\r\n` +
    'Content-Type: image/jpeg\r\n\r\n', 'utf8'));
  partes.push(arquivo, Buffer.from(`\r\n--${borda}--\r\n`, 'utf8'));
  return { tipo: `multipart/form-data; boundary=${borda}`, dados: Buffer.concat(partes) };
}

// O que pode ir para o nvr.config.json. Token fora do formato vira vazio: um
// token colado pela metade nao pode ficar "salvo" e falhar calado depois.
function normalizar(t) {
  const token = t && TOKEN.test(String(t.token || '').trim()) ? String(t.token).trim() : '';
  const chatId = token && t.chatId != null && /^-?\d{1,20}$/.test(String(t.chatId).trim()) ? String(t.chatId).trim() : '';
  return { token, chatId };
}

module.exports = Telegram;
module.exports.normalizar = normalizar;
module.exports.TOKEN = TOKEN;
