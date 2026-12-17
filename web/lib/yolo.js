'use strict';
// Detector de pessoas (e, se o dono ligar, de veiculos e animais): YOLO (v8/v11,
// ONNX) rodando no proprio PC.
//
// E o degrau do meio da escada: o alarme da camera diz "mexeu alguma coisa",
// isto diz "sao 2 pessoas, com 87% de certeza, nestas posicoes". Sem ele o
// painel avisaria a cada galho balancando e a cada carro passando.
//
// Duas escolhas que valem explicacao:
//
// 1) `onnxruntime-node` e OPCIONAL (optionalDependencies). Sem ele o NVR sobe
//    igual e a deteccao cai para "o que a camera disser" -- o projeto inteiro
//    foi feito para rodar so com o ffmpeg, e uma dependencia nativa que falha
//    de instalar nao pode derrubar a gravacao 24/7.
//
// 2) Quem decodifica o JPEG e o ffmpeg, nao uma biblioteca JS. Ele ja esta ali,
//    faz o redimensionamento e a borda (letterbox) no mesmo passo, e sai em
//    rgb24 cru, que e exatamente o que o modelo quer. Um decodificador de JPEG
//    em JS seria mais uma dependencia para fazer pior.
const { spawn } = require('child_process');
const fs = require('fs');

// Entrada do modelo (quadrada). O tamanho vem do proprio arquivo .onnx: o mesmo
// YOLO exportado em 480 ou 320 roda mais rapido e o gravador se ajusta sozinho
// (medicoes em bancada/resultados). Estes sao os que ele sabe reconhecer.
const TAMANHOS = [640, 480, 320];
// Grupos de classes do COCO que o painel sabe pedir. O modelo conhece 80; o
// resto (guarda-chuva, hidrante, pizza) nao e motivo de alerta numa casa.
// Carro, onibus e caminhao ficam no mesmo grupo de proposito: o modelo troca um
// pelo outro o tempo todo, e para o dono tanto faz.
const GRUPOS = {
  pessoa: { 0: 'pessoa' },
  veiculo: { 2: 'carro', 3: 'moto', 5: 'ônibus', 7: 'caminhão' },
  animal: { 15: 'gato', 16: 'cachorro' }
};
const IOU_NMS = 0.45;
const FFMPEG_MS = 10000;

let ort = null, ortErro = null;
function runtime() {
  if (ort || ortErro) return ort;
  try { ort = require('onnxruntime-node'); }
  catch (e) { ortErro = e.message; }
  return ort;
}

// Largura e altura lidas do cabecalho do JPEG (marcador SOFn). Evita um ffprobe
// so para saber o tamanho do quadro -- precisamos dele para devolver as caixas
// em coordenadas da imagem original.
function tamanhoJpeg(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    // SOF0..SOF15, menos DHT (c4), JPG (c8) e DAC (cc)
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

class Yolo {
  constructor(getConfig, log) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.sessao = null;
    this.carregando = null;
    this.entrada = null;
    this.tamanho = TAMANHOS[0];
    this.erro = null;
    this.ocupado = 0;
  }

  // Por que nao esta funcionando, em portugues, para o painel mostrar.
  status() {
    const cfg = this.getConfig();
    const modelo = cfg.yoloModel || '';
    if (!runtime()) {
      return { ok: false, motivo: 'onnxruntime-node nao instalado (rode `npm install` na pasta web)' };
    }
    if (!modelo || !fs.existsSync(modelo)) {
      return { ok: false, motivo: `modelo nao encontrado em ${modelo || '(vazio)'}` };
    }
    if (this.erro) return { ok: false, motivo: this.erro };
    return { ok: true, modelo, carregado: !!this.sessao, entrada: this.sessao ? this.tamanho : null };
  }

  // Lado da entrada do modelo. Primeiro pergunta ao arquivo; se esta versao do
  // onnxruntime nao disser (ou a exportacao for dinamica), experimenta os
  // tamanhos conhecidos com um quadro preto e fica com o primeiro que roda.
  async _tamanhoDoModelo(sessao, ORT) {
    try {
      const forma = sessao.inputMetadata && sessao.inputMetadata[0] && sessao.inputMetadata[0].shape;
      const lado = forma && Number(forma[2]);
      if (Number.isInteger(lado) && lado >= 64 && lado === Number(forma[3])) return lado;
    } catch (_) { /* cai na tentativa abaixo */ }
    for (const t of TAMANHOS) {
      try {
        await sessao.run({ [sessao.inputNames[0]]: new ORT.Tensor('float32', new Float32Array(3 * t * t), [1, 3, t, t]) });
        return t;
      } catch (_) { /* tamanho errado para este arquivo: tenta o proximo */ }
    }
    throw new Error('nao consegui descobrir o tamanho de entrada do modelo');
  }

  disponivel() { return this.status().ok; }

  async _carregar() {
    if (this.sessao) return this.sessao;
    if (this.carregando) return this.carregando;
    const st = this.status();
    if (!st.ok) throw new Error(st.motivo);
    const ORT = runtime();
    this.carregando = (async () => {
      const t0 = Date.now();
      // A CPU basta: o detector so roda quando alguma coisa aconteceu (uns
      // poucos quadros por minuto), nao a 30 fps. Um yolo11n em 640 leva
      // ~60 ms numa maquina destas -- nao vale a briga de instalar o build CUDA.
      const s = await ORT.InferenceSession.create(this.getConfig().yoloModel, {
        executionProviders: ['cpu'], graphOptimizationLevel: 'all'
      });
      this.entrada = s.inputNames[0];
      this.tamanho = await this._tamanhoDoModelo(s, ORT);
      this.log('detect', `modelo carregado em ${Date.now() - t0} ms (${this.getConfig().yoloModel}, entrada ${this.tamanho})`);
      return s;
    })();
    try { this.sessao = await this.carregando; return this.sessao; }
    catch (e) { this.erro = e.message; throw e; }
    finally { this.carregando = null; }
  }

  // JPEG -> Float32 [1,3,N,N] normalizado (N = entrada do modelo), com a borda
  // preta que mantem a proporcao. Devolve tambem a escala/borda para desfazer a
  // conta nas caixas.
  _preparar(jpeg) {
    const TAMANHO = this.tamanho;
    const dim = tamanhoJpeg(jpeg);
    if (!dim || !dim.w || !dim.h) return Promise.reject(new Error('JPEG ilegivel'));
    const escala = Math.min(TAMANHO / dim.w, TAMANHO / dim.h);
    const novoW = Math.round(dim.w * escala), novoH = Math.round(dim.h * escala);
    const padX = Math.floor((TAMANHO - novoW) / 2), padY = Math.floor((TAMANHO - novoH) / 2);
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'image2pipe', '-i', 'pipe:0',
      '-vf', `scale=${novoW}:${novoH},pad=${TAMANHO}:${TAMANHO}:${padX}:${padY}:color=black`,
      '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'];
    return new Promise((resolve, reject) => {
      const proc = spawn(this.getConfig().ffmpeg, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      const pedacos = [];
      const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_) {} }, FFMPEG_MS);
      proc.stdout.on('data', d => pedacos.push(d));
      proc.on('error', (e) => { clearTimeout(timer); reject(e); });
      proc.on('close', () => {
        clearTimeout(timer);
        const rgb = Buffer.concat(pedacos);
        if (rgb.length < TAMANHO * TAMANHO * 3) return reject(new Error('ffmpeg nao decodificou o quadro'));
        // rgb24 intercalado -> tres planos, 0..1 (layout NCHW que o modelo espera)
        const dados = new Float32Array(3 * TAMANHO * TAMANHO);
        const plano = TAMANHO * TAMANHO;
        for (let i = 0; i < plano; i++) {
          dados[i] = rgb[i * 3] / 255;
          dados[plano + i] = rgb[i * 3 + 1] / 255;
          dados[2 * plano + i] = rgb[i * 3 + 2] / 255;
        }
        resolve({ dados, escala, padX, padY, largura: dim.w, altura: dim.h });
      });
      proc.stdin.on('error', () => {});
      proc.stdin.end(jpeg);
    });
  }

  // Pessoas num JPEG. Devolve [{ score, box: {x,y,w,h} em 0..1 }] -- normalizado
  // porque as zonas do painel tambem sao, e assim nao dependem da resolucao.
  async pessoas(jpeg, minScore) {
    return (await this.detectar(jpeg, ['pessoa'], minScore)).map(o => ({ score: o.score, box: o.box }));
  }

  // O mesmo para os grupos pedidos ('pessoa', 'veiculo', 'animal'). Devolve
  // [{ grupo, rotulo, score, box }]. E UMA passada do modelo, peca-se o que
  // pedir: olhar veiculos alem de pessoas nao custa processador a mais.
  async detectar(jpeg, grupos, minScore) {
    const limite = minScore != null ? minScore : (Number(this.getConfig().detectMinScore) || 0.45);
    const quer = new Map();   // classe do COCO -> [grupo, rotulo]
    for (const g of grupos || []) for (const [c, rotulo] of Object.entries(GRUPOS[g] || {})) quer.set(Number(c), [g, rotulo]);
    const sessao = await this._carregar();
    const ORT = runtime();
    const prep = await this._preparar(jpeg);
    this.ocupado++;
    let saida;
    try {
      const tensor = new ORT.Tensor('float32', prep.dados, [1, 3, this.tamanho, this.tamanho]);
      const r = await sessao.run({ [this.entrada]: tensor });
      saida = r[Object.keys(r)[0]];
    } finally { this.ocupado--; }

    // YOLOv8/v11: [1, 4+classes, caixas]. Os 4 primeiros sao cx,cy,w,h; o resto
    // e a confianca por classe (sem "objectness" separado, ao contrario do v5).
    const [, campos, nCaixas] = saida.dims;
    const d = saida.data;
    const achados = [];
    for (let i = 0; i < nCaixas; i++) {
      // a classe pedida precisa ser a MELHOR da caixa: senao um cachorro com 0.5
      // de pessoa e 0.9 de cachorro entraria como gente
      let melhor = -1, score = limite;
      for (let c = 0; c < campos - 4; c++) {
        const s = d[(4 + c) * nCaixas + i];
        if (s >= score) { score = s; melhor = c; }
      }
      if (melhor < 0 || !quer.has(melhor)) continue;
      const [grupo, rotulo] = quer.get(melhor);
      const cx = d[i], cy = d[nCaixas + i], w = d[2 * nCaixas + i], h = d[3 * nCaixas + i];
      achados.push({ score, cx, cy, w, h, grupo, rotulo });
    }
    // Sobrepostos saem por grupo: a pessoa em cima da moto tem a caixa quase
    // igual a da moto, e nao pode sumir porque a moto teve nota maior.
    const semRepetir = [...new Set(achados.map(c => c.grupo))]
      .flatMap(g => this._nms(achados.filter(c => c.grupo === g)));
    return semRepetir.map(b => {
      const x = (b.cx - b.w / 2 - prep.padX) / prep.escala;
      const y = (b.cy - b.h / 2 - prep.padY) / prep.escala;
      const w = b.w / prep.escala, h = b.h / prep.escala;
      const cortar = (v, max) => Math.min(1, Math.max(0, v / max));
      return {
        grupo: b.grupo, rotulo: b.rotulo,
        score: Number(b.score.toFixed(3)),
        box: {
          x: cortar(x, prep.largura), y: cortar(y, prep.altura),
          w: cortar(w, prep.largura), h: cortar(h, prep.altura)
        }
      };
    });
  }

  // Supressao de sobrepostos: o modelo cospe varias caixas para a mesma pessoa.
  _nms(caixas) {
    const ordenadas = caixas.sort((a, b) => b.score - a.score);
    const ficam = [];
    for (const c of ordenadas) {
      let sobrepoe = false;
      for (const k of ficam) {
        const x1 = Math.max(c.cx - c.w / 2, k.cx - k.w / 2);
        const y1 = Math.max(c.cy - c.h / 2, k.cy - k.h / 2);
        const x2 = Math.min(c.cx + c.w / 2, k.cx + k.w / 2);
        const y2 = Math.min(c.cy + c.h / 2, k.cy + k.h / 2);
        const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
        const uniao = c.w * c.h + k.w * k.h - inter;
        if (uniao > 0 && inter / uniao > IOU_NMS) { sobrepoe = true; break; }
      }
      if (!sobrepoe) ficam.push(c);
      if (ficam.length >= 32) break;
    }
    return ficam;
  }
}

module.exports = Yolo;
module.exports.GRUPOS = GRUPOS;
