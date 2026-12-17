'use strict';
// Memoria do que esta parado no quadro de uma camera.
//
// Pessoa e novidade toda vez que aparece. Carro nao: o do vizinho passa o dia
// estacionado na frente do portao, e sem esta memoria ele seria "detectado" a
// cada 3 segundos para sempre. A regra e a de quem olha pela janela: avisa
// quando o carro CHEGA, e nao fala mais dele enquanto ele continuar ali.
//
// Um objeto e "o mesmo de antes" se cai em cima (IoU) de um do mesmo grupo
// visto ha pouco. Ele so volta a ser novidade depois de sumir por ESQUECE_MS --
// folga para o modelo, que perde o carro por alguns quadros quando passa um
// onibus na frente ou quando a luz muda.
//
// A primeira olhada depois de ligar so aprende a cena: o servidor reinicia e os
// carros que ja estavam la nao sao noticia.
const ESQUECE_MS = 30 * 60e3;
const IOU_MESMO = 0.5;

function iou(a, b) {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const uniao = a.w * a.h + b.w * b.h - inter;
  return uniao > 0 ? inter / uniao : 0;
}

class Parados {
  constructor() {
    this.vistos = [];       // { grupo, box, t }
    this.aprendeu = false;
  }

  // Recebe o que o modelo achou agora e devolve so o que e novidade.
  novos(objetos, agora = Date.now()) {
    this.vistos = this.vistos.filter(v => agora - v.t < ESQUECE_MS);
    const out = [];
    for (const o of objetos) {
      const igual = this.vistos.find(v => v.grupo === o.grupo && iou(v.box, o.box) >= IOU_MESMO);
      // a caixa acompanha o objeto: quem manobra devagar continua sendo o mesmo
      if (igual) { igual.t = agora; igual.box = o.box; continue; }
      this.vistos.push({ grupo: o.grupo, box: o.box, t: agora });
      out.push(o);
    }
    if (!this.aprendeu) { this.aprendeu = true; return []; }
    return out;
  }
}

module.exports = Parados;
module.exports.iou = iou;
