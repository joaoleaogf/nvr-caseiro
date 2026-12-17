'use strict';
// Confere que o detector se ajusta ao tamanho de entrada do arquivo .onnx e que
// as caixas saem no mesmo lugar em 640, 480 e 320. Precisa do onnxruntime-node,
// de um ffmpeg e dos modelos; sem eles, avisa o que falta e sai sem falhar.
//
//   node testes/testar-entrada-modelo.js <pasta com yolo11n_onnx_<res>.onnx> <quadro.jpg> [ffmpeg]
//
// Imprime, por modelo, a entrada descoberta, o tempo medio de 5 passadas e as
// pessoas achadas (nota e caixa). Os tempos sao desta maquina e incluem o
// ffmpeg que decodifica o quadro.
const fs = require('fs');
const path = require('path');
const Yolo = require('../lib/yolo');

if (process.argv.includes('--help') || process.argv.length < 4) {
  console.log('uso: node testes/testar-entrada-modelo.js <pasta dos modelos> <quadro.jpg> [caminho do ffmpeg]');
  process.exit(process.argv.includes('--help') ? 0 : 1);
}
const [pasta, quadro, ffmpeg = 'ffmpeg'] = process.argv.slice(2);
const jpeg = fs.readFileSync(quadro);
const iou = (a, b) => {
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return x * y / (a.w * a.h + b.w * b.h - x * y);
};

(async () => {
  let referencia = null, falhou = false;
  for (const lado of [640, 480, 320]) {
    const modelo = path.join(pasta, `yolo11n_onnx_${lado}.onnx`);
    if (!fs.existsSync(modelo)) { console.log(`${lado}: sem ${modelo}, pulando`); continue; }
    const y = new Yolo(() => ({ yoloModel: modelo, ffmpeg, detectMinScore: 0.35 }), () => {});
    if (!y.disponivel()) { console.log(`nao da para testar: ${y.status().motivo}`); return; }
    let pessoas = await y.pessoas(jpeg);          // a primeira passada carrega o modelo
    const t0 = Date.now();
    for (let i = 0; i < 5; i++) pessoas = await y.pessoas(jpeg);
    const ms = (Date.now() - t0) / 5;
    const descoberta = y.status().entrada;
    console.log(`${lado}: entrada descoberta ${descoberta} | ${ms.toFixed(0)} ms por quadro | ` +
      pessoas.map(p => `${p.score.toFixed(2)} @ ${p.box.x.toFixed(2)},${p.box.y.toFixed(2)} ${p.box.w.toFixed(2)}x${p.box.h.toFixed(2)}`).join(' ; '));
    if (descoberta !== lado) { falhou = true; console.log(`   FALHOU: esperava entrada ${lado}`); }
    if (!referencia) referencia = pessoas;
    else if (referencia.length && pessoas.length) {
      const melhor = Math.max(...pessoas.map(p => iou(p.box, referencia[0].box)));
      console.log(`   sobreposicao com a caixa principal do 640: ${melhor.toFixed(2)}`);
      if (melhor < 0.6) { falhou = true; console.log('   FALHOU: a caixa saiu em outro lugar'); }
    }
  }
  if (falhou) process.exitCode = 1;
})().catch(e => { console.error(e); process.exitCode = 1; });
