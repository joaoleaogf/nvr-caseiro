'use strict';
// Regras da casa: para onde vai cada alerta.
//
// A triagem responde "isto e uma deteccao que presta?". As regras respondem
// outra pergunta: "dado O QUE foi, ONDE, A QUE HORAS e se tem gente em casa,
// quem precisa saber?". Os destinos, do mais quieto ao mais barulhento:
//
//   registro   fica so na auditoria (Alertas -> Tudo), como o que a triagem corta
//   painel     entra na lista de alertas e no numero vermelho, sem tocar ninguem
//   aviso      entra na lista e sai pelos canais escolhidos: push (o app do
//              painel), telegram (lib/telegram.js) e/ou email (lib/email.js)
//
// As regras sao lidas de cima para baixo e vale a PRIMEIRA que casar. Se
// nenhuma casar, o alerta segue o comportamento de sempre (Ajustes -> Avisos e
// as opcoes de cada camera) -- uma casa sem regra nenhuma nao muda nada.
//
// Uma regra de "aviso" e uma decisao explicita do dono: ela passa por cima dos
// interruptores de Avisos, do "so registrar" da camera e do horario de silencio
// (a regra ja tem o seu proprio horario). Ela NAO passa por cima da triagem: um
// poste com 40% de "pessoa" continua nao sendo motivo para acordar ninguem.

const TIPOS = ['person', 'vehicle', 'animal', 'arrival', 'departure', 'tamper', 'offline', 'portao', 'disco', 'resumo'];
const DESTINOS = ['registro', 'painel', 'aviso'];
const CANAIS = ['push', 'telegram', 'email'];
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_REGRAS = 40;

const lista = (v, max = 30) => (Array.isArray(v) ? v : []).map(x => String(x).trim()).filter(Boolean).slice(0, max);

function normalizar(regras) {
  if (!Array.isArray(regras)) return [];
  const ids = new Set();
  const out = [];
  for (const r of regras.slice(0, MAX_REGRAS)) {
    if (!r || typeof r !== 'object') continue;
    const tipos = lista(r.tipos).filter(t => TIPOS.includes(t));
    const destino = DESTINOS.includes(r.destino) ? r.destino : null;
    if (!tipos.length || !destino) continue;     // regra sem "o que" ou sem "para onde" nao diz nada
    let id = String(r.id || '').replace(/[^\w-]/g, '').slice(0, 24);
    while (!id || ids.has(id)) id = Math.random().toString(36).slice(2, 10);
    ids.add(id);
    const h = r.horario && HORA.test(r.horario.de) && HORA.test(r.horario.ate) && r.horario.de !== r.horario.ate
      ? { de: r.horario.de, ate: r.horario.ate } : null;
    const canais = lista(r.canais).filter(c => CANAIS.includes(c));
    out.push({
      id,
      nome: String(r.nome || '').trim().slice(0, 60) || 'Regra sem nome',
      ligada: r.ligada !== false,
      tipos,
      cameras: lista(r.cameras),             // vazio = qualquer camera
      zonas: lista(r.zonas),                 // vazio = qualquer zona (ou nenhuma)
      horario: h,                            // null = o dia todo; "22:00 -> 06:00" atravessa a meia-noite
      casa: ['vazia', 'ocupada'].includes(r.casa) ? r.casa : 'tanto',
      destino,
      canais: destino === 'aviso' ? (canais.length ? canais : ['push']) : []
    });
  }
  return out;
}

const minutos = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

function noHorario(h, t) {
  if (!h) return true;
  const d = new Date(t);
  const agora = d.getHours() * 60 + d.getMinutes();
  const de = minutos(h.de), ate = minutos(h.ate);
  return de < ate ? (agora >= de && agora < ate) : (agora >= de || agora < ate);
}

function casa(r, ev) {
  // "voltou" segue a mesma regra de "caiu", como nos interruptores de Avisos
  const tipo = ev.type === 'online' ? 'offline' : ev.type;
  if (!r.ligada || !r.tipos.includes(tipo)) return false;
  if (r.cameras.length && !r.cameras.includes(ev.camId)) return false;
  if (r.zonas.length && !r.zonas.includes(ev.zone)) return false;
  if (!noHorario(r.horario, ev.t)) return false;
  if (r.casa !== 'tanto') {
    // sem saber se tem gente em casa (servidor acabou de subir, ninguem
    // cadastrado) a condicao nao foi atendida: a regra nao casa e a proxima decide
    const vazia = ev.meta ? ev.meta.casaVazia : undefined;
    if (vazia !== true && vazia !== false) return false;
    if ((r.casa === 'vazia') !== vazia) return false;
  }
  return true;
}

// A primeira regra que casa com o evento, ou null. `regras` ja normalizadas.
function decidir(regras, ev) {
  for (const r of regras || []) if (casa(r, ev)) return r;
  return null;
}

// Regras + triagem numa resposta so, no formato que o evento guarda em
// `triagem`: { passa, regra, motivo } quando fica so no registro, ou
// { passa: true, porRegra, destino, canais } quando uma regra escolheu o destino.
// Sem regra que case, devolve o que a triagem disser, sem `destino` -- e quem
// avisa segue o comportamento de sempre.
function triar(regras, triagem, ev) {
  const regra = decidir(regras, ev);
  if (regra && regra.destino === 'registro') {
    return { passa: false, regra: 'regra', motivo: `regra “${regra.nome}”: só no registro` };
  }
  const r = triagem.avaliar(ev);
  if (!r.passa || !regra) return r;
  return Object.assign({}, r, { porRegra: regra.nome, destino: regra.destino, canais: regra.canais });
}

module.exports = { normalizar, decidir, triar, noHorario, TIPOS, DESTINOS, CANAIS };
