'use strict';
// Descricao do alerta por IA: "homem de boné segurando uma caixa no portão" no
// lugar de "Pessoa · Portão 1". E a parte "nuvem so no evento" do plano: a
// deteccao continua local (YOLO) e so a FOTO de um alerta que vai virar aviso no
// celular sai de casa -- nunca o video, nunca as cameras em tempo real.
//
// Desligado ate o dono colar uma chave em Ajustes → IA. Dois provedores, e quem
// decide e a propria chave: "AIza..." e Google (Gemini, tem plano gratuito),
// "sk-ant-..." e Anthropic (Claude, pago). A chave fica no nvr.config.json e
// nunca vai para o navegador.
//
// Diferenca que importa numa casa: no plano GRATUITO do Gemini o Google pode
// usar o que recebe para melhorar os produtos dele (inclusive com revisao
// humana). O painel diz isso ao lado do campo da chave.
const fs = require('fs');
const https = require('https');

const MODELO = 'claude-haiku-4-5-20251001';   // barato e rapido: ~R$ 0,004 por foto
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';

const provedorDa = (chave) => /^AIza/.test(String(chave || '')) ? 'google' : 'anthropic';

// Qual Gemini usar: os nomes mudam a cada geracao, entao pergunta a propria API
// e fica com o "flash-lite" estavel mais novo (o mais barato, e o do plano
// gratuito); sem ele, o "flash".
function escolherGemini(modelos) {
  const bons = (modelos || []).filter(m =>
    (m.supportedGenerationMethods || []).includes('generateContent') &&
    !/preview|exp|tts|image|live|audio|embedding|thinking/i.test(m.name));
  const versao = (n) => (/gemini-(\d+(?:\.\d+)?)/.exec(n) || [])[1] || '0';
  const melhor = (re) => bons.filter(m => re.test(m.name))
    .sort((a, b) => Number(versao(b.name)) - Number(versao(a.name)) || a.name.length - b.name.length)[0];
  const m = melhor(/flash-lite/) || melhor(/flash/);
  return m ? m.name.replace(/^models\//, '') : null;
}
// Quanto um pedido pode levar. O aviso NAO espera tudo isso (ver server.js: ele
// segue em ~6 s); a descricao que chegar depois ainda vai para o alerta. Medido
// em 18/09 no Gemini gratuito: a maioria em 1-3 s, algumas em 9-15 s.
const TEMPO_MS = 30000;
const POR_HORA = 60;                           // teto de gasto: enxurrada de alertas nao vira conta alta

const PROMPT = 'Esta é uma foto de câmera de segurança de uma casa (as pessoas detectadas estão ' +
  'marcadas com caixa verde). Descreva em português, em no máximo 14 palavras, o que as pessoas ' +
  'marcadas estão fazendo e o que carregam (ex.: "entregador com caixa tocando o interfone", ' +
  '"dois homens olhando por cima do portão"). Não tente identificar quem é a pessoa nem dizer ' +
  'etnia. Responda só a descrição, sem ponto final.';

class Ia {
  constructor(getConfig, log, { tempoMs = TEMPO_MS } = {}) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.tempoMs = tempoMs;
    this.chamadas = [];   // instantes das ultimas chamadas (teto por hora)
    this.ultimoErro = null;
    this.gemini = null;   // { chave, modelo } escolhido da ultima vez
  }

  ligada() {
    const ia = this.getConfig().ia || {};
    return !!(ia.ligado && ia.chave);
  }

  status() {
    const ia = this.getConfig().ia || {};
    const hora = Date.now() - 3600000;
    const provedor = ia.chave ? provedorDa(ia.chave) : null;
    return { ligado: !!ia.ligado, temChave: !!ia.chave, provedor,
      modelo: provedor === 'google' ? (this.gemini && this.gemini.modelo) || 'gemini (escolhido no primeiro uso)' : MODELO,
      ultimaHora: this.chamadas.filter(t => t > hora).length, limitePorHora: POR_HORA, erro: this.ultimoErro };
  }

  // Descreve um JPEG. Devolve a frase ou null (desligada, sem cota, falhou,
  // demorou): quem chama segue com o texto de sempre.
  async descrever(jpeg) {
    if (!this.ligada() || !jpeg || !jpeg.length) return null;
    const agora = Date.now();
    this.chamadas = this.chamadas.filter(t => t > agora - 3600000);
    if (this.chamadas.length >= POR_HORA) { this.ultimoErro = `limite de ${POR_HORA} descrições por hora`; return null; }
    this.chamadas.push(agora);
    try {
      const texto = provedorDa(this.getConfig().ia.chave) === 'google'
        ? await this._gemini(jpeg) : await this._claude(jpeg);
      const limpo = texto.trim().replace(/^["“]|["”.]$/g, '').slice(0, 160);
      this.ultimoErro = null;
      return limpo || null;
    } catch (e) {
      this.ultimoErro = e.message;
      this.log('ia', `nao descreveu: ${e.message}`);
      return null;
    }
  }

  descreverArquivo(caminho) {
    let jpeg = null;
    try { jpeg = fs.readFileSync(caminho); } catch (_) { return Promise.resolve(null); }
    return this.descrever(jpeg);
  }

  async _claude(jpeg) {
    const r = await this._pedir(jpeg);
    return ((r.content || []).find(c => c.type === 'text') || {}).text || '';
  }

  async _gemini(jpeg) {
    const chave = this.getConfig().ia.chave;
    if (!this.gemini || this.gemini.chave !== chave) {
      const lista = await postJson(`${GEMINI}/models?pageSize=200`, null, { 'x-goog-api-key': chave }, 'GET', this.tempoMs);
      const modelo = escolherGemini(lista.models);
      if (!modelo) throw new Error('nenhum modelo Gemini com imagem disponível para esta chave');
      this.gemini = { chave, modelo };
      this.log('ia', `usando ${modelo}`);
    }
    const r = await postJson(`${GEMINI}/models/${this.gemini.modelo}:generateContent`, {
      contents: [{ parts: [
        { inline_data: { mime_type: 'image/jpeg', data: jpeg.toString('base64') } },
        { text: PROMPT }
      ] }],
      // folga para modelo que "pensa" antes de responder
      generationConfig: { maxOutputTokens: 400, temperature: 0.2 }
    }, { 'x-goog-api-key': chave }, 'POST', this.tempoMs);
    const partes = (((r.candidates || [])[0] || {}).content || {}).parts || [];
    return partes.filter(p => p.text && !p.thought).map(p => p.text).join(' ');
  }

  _pedir(jpeg) {
    const corpo = JSON.stringify({
      model: MODELO, max_tokens: 80,
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg.toString('base64') } },
        { type: 'text', text: PROMPT }
      ] }]
    });
    return new Promise((resolve, reject) => {
      const req = https.request({
        host: 'api.anthropic.com', path: '/v1/messages', method: 'POST', timeout: this.tempoMs,
        headers: {
          'content-type': 'application/json', 'content-length': Buffer.byteLength(corpo),
          'x-api-key': this.getConfig().ia.chave, 'anthropic-version': '2023-06-01'
        }
      }, (res) => {
        let d = '';
        res.on('data', c => { if (d.length < 1e6) d += c; });
        res.on('end', () => {
          let j = null; try { j = JSON.parse(d); } catch (_) {}
          if (res.statusCode === 200 && j) return resolve(j);
          const msg = (j && j.error && j.error.message) || `a API respondeu ${res.statusCode}`;
          reject(new Error(res.statusCode === 401 ? 'chave da API recusada' : msg));
        });
      });
      req.on('timeout', () => req.destroy(new Error('a API demorou demais')));
      req.on('error', reject);
      req.end(corpo);
    });
  }
}

// Pedido JSON generico (o do Gemini). Erro vira mensagem em portugues legivel.
function postJson(endereco, corpo, cabecalhos, metodo = 'POST', tempoMs = TEMPO_MS) {
  const u = new URL(endereco);
  const dados = corpo ? JSON.stringify(corpo) : null;
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: u.host, path: u.pathname + u.search, method: metodo, timeout: tempoMs,
      headers: Object.assign({ 'content-type': 'application/json' },
        dados ? { 'content-length': Buffer.byteLength(dados) } : {}, cabecalhos)
    }, (res) => {
      let d = '';
      res.on('data', c => { if (d.length < 4e6) d += c; });
      res.on('end', () => {
        let j = null; try { j = JSON.parse(d); } catch (_) {}
        if (res.statusCode === 200 && j) return resolve(j);
        const msg = (j && j.error && j.error.message) || `a API respondeu ${res.statusCode}`;
        reject(new Error(res.statusCode === 400 && /API key/i.test(msg) ? 'chave da API recusada'
          : res.statusCode === 429 ? 'limite do plano da API atingido (tenta de novo mais tarde)' : msg));
      });
    });
    req.on('timeout', () => req.destroy(new Error('a API demorou demais')));
    req.on('error', reject);
    req.end(dados || undefined);
  });
}

module.exports = Ia;
module.exports.MODELO = MODELO;
module.exports.escolherGemini = escolherGemini;
module.exports.provedorDa = provedorDa;
