'use strict';
// Triagem: separa "isso me interessa" de "isso e a rua passando".
//
// Registrar e avisar ja eram coisas diferentes (cam.notify); isto e o degrau que
// faltava no meio: TODO evento continua sendo gravado -- a auditoria do painel
// mostra tudo, com o motivo de cada corte -- e a triagem so decide quem sobe
// para o feed de alertas, conta no numero vermelho e toca o celular.
//
// As regras sao as quatro coisas que enchiam o painel numa camera de portao
// apontada para a calcada:
//
//   confianca   o YOLO achou "pessoa" com 56%: metade das vezes e um poste
//   longe       a pessoa ocupa 6% da altura do quadro: esta na rua, nao no portao
//   passagem    ficou 2 s no quadro e sumiu: passou reto (desligado por padrao,
//               porque segurar o alerta ate a pessoa ficar atrasa o aviso)
//   enxurrada   o decimo quinto alerta da mesma camera na mesma hora nao
//               acrescenta nada a quem ja recebeu os catorze primeiros
//
// Quem cai em "passagem" (ou em "confianca", quando um quadro melhor chega)
// pode ser promovido depois: o evento aberto cresce enquanto a pessoa fica no
// quadro e a triagem e refeita a cada atualizacao. So sobe de barrado para
// alerta, nunca o contrario: um alerta que ja tocou o celular nao pode sumir
// do feed.
const JANELA_MS = 3600000;   // a "ultima hora" do teto por camera
const DETECTADO = new Set(['person', 'vehicle', 'animal']);

const PADRAO = {
  ligada: true,
  minScore: 0.75,     // confianca minima para virar alerta (o YOLO ja corta em detectMinScore)
  minAltura: 0.12,    // altura da pessoa em fracao do quadro: abaixo disto esta longe demais
  minSegundos: 0,     // quanto tempo a pessoa precisa ficar; 0 = basta aparecer
  maxPorHora: 12      // alertas por camera por hora; 0 = sem teto
};

const pct = (v) => `${Math.round(v * 100)}%`;

// O que "altura da pessoa" quer dizer: a maior das caixas do quadro. Uma pessoa
// no portao e grande na imagem; a da calcada do outro lado da rua, minuscula.
function maiorAltura(ev) {
  const caixas = (ev.meta && ev.meta.boxes) || [];
  let maior = 0;
  for (const b of caixas) if (b && Number(b.h) > maior) maior = Number(b.h);
  return maior || null;
}

class Triagem {
  constructor(getConfig, log) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.aprovados = [];   // { id, camId, t } dos que viraram alerta na ultima hora
  }

  regras() { return Object.assign({}, PADRAO, this.getConfig().triagem || {}); }

  // Devolve { passa: true } ou { passa: false, regra, motivo }. O motivo e o que
  // a auditoria mostra embaixo do cartao -- escrito para o dono da casa ler e
  // saber que numero mexer em Ajustes.
  avaliar(ev, agora = Date.now()) {
    const t = this.regras();
    this.aprovados = this.aprovados.filter(a => a.t > agora - JANELA_MS);
    // ja virou alerta antes (evento que cresceu): nao volta atras
    if (this.aprovados.some(a => a.id === ev.id)) return { passa: true };
    // so o que o modelo detecta faz volume. Camera sem sinal, disco cheio e
    // chegada de morador sao poucos e cada um importa.
    if (!t.ligada || !DETECTADO.has(ev.type)) return { passa: true };

    const barrar = (regra, motivo) => ({ passa: false, regra, motivo });

    // sem o modelo o evento vem sem nota: ai vale o que a camera disse
    if (ev.score != null && ev.score < t.minScore) {
      return barrar('confianca', `confiança de ${pct(ev.score)} — o mínimo para virar alerta é ${pct(t.minScore)}`);
    }
    // "longe" e medida de gente: um carro na rua e baixo no quadro por natureza
    const altura = ev.type === 'person' ? maiorAltura(ev) : null;
    if (altura != null && t.minAltura > 0 && altura < t.minAltura) {
      return barrar('longe', `pessoa ocupando ${pct(altura)} da altura do quadro — longe demais (o mínimo é ${pct(t.minAltura)})`);
    }
    const durou = Math.max(0, (ev.endT || ev.t) - ev.t);
    if (t.minSegundos > 0 && durou < t.minSegundos * 1000) {
      return barrar('passagem', `ficou ${Math.round(durou / 1000)} s no quadro — passou reto (o mínimo é ${t.minSegundos} s)`);
    }
    const naHora = this.aprovados.filter(a => a.camId === ev.camId).length;
    if (t.maxPorHora > 0 && naHora >= t.maxPorHora) {
      return barrar('enxurrada', `${naHora} alertas desta câmera na última hora — o teto é ${t.maxPorHora}`);
    }

    this.aprovados.push({ id: ev.id, camId: ev.camId || null, t: agora });
    return { passa: true };
  }

  status() {
    const agora = Date.now();
    this.aprovados = this.aprovados.filter(a => a.t > agora - JANELA_MS);
    return { regras: this.regras(), naUltimaHora: this.aprovados.length };
  }
}

module.exports = Triagem;
module.exports.PADRAO = PADRAO;
module.exports.maiorAltura = maiorAltura;
