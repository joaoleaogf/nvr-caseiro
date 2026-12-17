'use strict';
// Descoberta de cameras: acha o que existe na rede sem ninguem digitar IP.
//
// Tres fontes, porque nenhuma sozinha pega tudo:
//   DVRIP  - broadcast na porta 34569 (mensagem 1530). E como o app iCSee acha
//            as Xiongmai; elas respondem com IP, MAC, numero de serie e nome.
//   ONVIF  - WS-Discovery em multicast. A maioria das marcas responde; a Yoosee
//            desta casa nao respondeu (medido em 18/09/2026).
//   portas - os aparelhos que a varredura de presenca ja enxerga (tabela ARP),
//            testados na 554 (RTSP), 34567 (DVRIP) e 5000/8899 (ONVIF). Pega o
//            que ficou calado nos dois protocolos acima.
//
// E o MAC e o que importa no fim: e ele que reencontra a camera quando o
// roteador troca o IP dela depois de uma queda de luz (ver reconciliar()).
const dgram = require('dgram');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { DvripClient } = require('./dvrip');
const { rtspUrl, rtspInputArgs } = require('./config');

const ESPERA_MS = 3500;          // quanto tempo ouvir respostas de broadcast
const PORTAS = [554, 34567, 8899, 5000];
// Tentativas por porta, em ms. Medido: a camera responde em poucos ms, mas o
// Wi-Fi dela em economia de energia da picos de ~1 s -- uma tentativa unica de
// 700 ms perdia a Yoosee (a unica que so aparece por aqui) numa busca sim,
// noutra nao. So repete em timeout: porta recusada responde na hora. As portas
// de um aparelho vao em paralelo: sequenciais, um celular que ignora a 554
// custava 4 portas x todas as tentativas, e a busca levava 22 s.
const TENTATIVAS_MS = [700, 1800];
const SONDAS_SIMULTANEAS = 24;
const FOTO_MS = 15000;

const normalizaMac = (m) => String(m || '').toLowerCase().replace(/[^0-9a-f]/g, '')
  .replace(/(.{2})(?=.)/g, '$1:');

// --- DVRIP ------------------------------------------------------------------
function buscarDvrip() {
  return new Promise((resolve) => {
    const achados = [];
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    s.on('error', () => { try { s.close(); } catch (_) {} resolve(achados); });
    s.on('message', (m, r) => {
      if (m.length < 20 || m[0] !== 0xff || m.readUInt16LE(14) !== 1531) return;
      let j = {};
      try { j = JSON.parse(String(m.subarray(20)).replace(/[\0\n\r]+$/, '')); } catch (_) { return; }
      const n = j['NetWork.NetCommon'] || {};
      // HostIP vem como hexadecimal little-endian ("0x3201A8C0" = 192.168.1.50)
      const hex = String(n.HostIP || '');
      const ip = /^0x[0-9a-f]+$/i.test(hex)
        ? [0, 8, 16, 24].map(b => (parseInt(hex, 16) >>> b) & 255).join('.') : r.address;
      achados.push({ ip, mac: normalizaMac(n.MAC), serial: n.SN || null,
        nome: n.HostName || null, portaDvrip: n.TCPPort || 34567 });
    });
    s.bind(34569, () => {
      try { s.setBroadcast(true); } catch (_) {}
      const pkt = Buffer.alloc(20);
      pkt[0] = 0xff;
      pkt.writeUInt16LE(1530, 14);
      const manda = () => s.send(pkt, 34569, '255.255.255.255', () => {});
      manda();
      setTimeout(manda, 600);   // UDP perde pacote; a segunda tentativa custa nada
      setTimeout(() => { try { s.close(); } catch (_) {} resolve(achados); }, ESPERA_MS);
    });
  });
}

// --- ONVIF ------------------------------------------------------------------
function buscarOnvif() {
  return new Promise((resolve) => {
    const achados = [];
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const probe = '<?xml version="1.0" encoding="UTF-8"?>' +
      '<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" ' +
      'xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" ' +
      'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" ' +
      'xmlns:dn="http://www.onvif.org/ver10/network/wsdl"><e:Header>' +
      `<w:MessageID>uuid:${crypto.randomUUID()}</w:MessageID>` +
      '<w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>' +
      '<w:Action e:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>' +
      '</e:Header><e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>';
    s.on('error', () => { try { s.close(); } catch (_) {} resolve(achados); });
    s.on('message', (m, r) => {
      const x = String(m);
      const escopos = (/Scopes>([^<]+)</.exec(x) || [])[1] || '';
      const nome = (/onvif:\/\/www\.onvif\.org\/name\/([^\s<]+)/.exec(escopos) || [])[1];
      const hw = (/onvif:\/\/www\.onvif\.org\/hardware\/([^\s<]+)/.exec(escopos) || [])[1];
      achados.push({ ip: r.address, nome: nome ? decodeURIComponent(nome) : null,
        hardware: hw ? decodeURIComponent(hw) : null });
    });
    s.bind(0, () => {
      const manda = () => s.send(probe, 3702, '239.255.255.250', () => {});
      manda();
      setTimeout(manda, 600);
      setTimeout(() => { try { s.close(); } catch (_) {} resolve(achados); }, ESPERA_MS);
    });
  });
}

// --- portas -----------------------------------------------------------------
function tentarPorta(ip, porta, ms) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: ip, port: porta });
    const fim = (r) => { sock.destroy(); resolve(r); };
    sock.setTimeout(ms, () => fim('timeout'));
    sock.once('connect', () => fim('aberta'));
    sock.once('error', () => fim('fechada'));
  });
}

async function portaAberta(ip, porta) {
  for (const ms of TENTATIVAS_MS) {
    const r = await tentarPorta(ip, porta, ms);
    if (r !== 'timeout') return r === 'aberta';
  }
  return false;
}

async function sondar(ips) {
  const out = new Map();
  const fila = [...ips];
  const trabalho = async () => {
    while (fila.length) {
      const ip = fila.shift();
      const r = await Promise.all(PORTAS.map(p => portaAberta(ip, p)));
      out.set(ip, PORTAS.filter((_, i) => r[i]));
    }
  };
  await Promise.all(Array.from({ length: Math.min(SONDAS_SIMULTANEAS, fila.length) }, trabalho));
  return out;
}

// Palpite de modelo pelo que respondeu. So existem dois perfis de camera no
// projeto (ver MODELS em config.js), entao o resto vira "rtsp" e o usuario
// escolhe.
function palpite(c) {
  if (c.fontes.includes('dvrip') || c.portas.includes(34567)) return 'xiongmai';
  if (c.fontes.includes('onvif') || c.portas.includes(5000) || c.portas.includes(8899)) return 'yoosee';
  return null;
}

// Tudo o que parece camera na rede, ja casado com o que esta cadastrado.
// `vizinhos` = [{ ip, mac }] da varredura de presenca.
async function buscar(cfg, vizinhos) {
  // A varredura de portas dos vizinhos roda ENQUANTO se espera as respostas de
  // broadcast: as duas coisas levam uns 3 s, e em sequencia somariam.
  const macDoIp = new Map((vizinhos || []).map(v => [v.ip, v.mac]));
  const valido = ip => /^\d+\.\d+\.\d+\.\d+$/.test(ip) && !/\.(0|255)$/.test(ip);
  const [dv, on, portasViz] = await Promise.all([
    buscarDvrip(), buscarOnvif(), sondar([...macDoIp.keys()].filter(valido))
  ]);
  const porIp = new Map();
  const junta = (ip, dados, fonte) => {
    const c = porIp.get(ip) || { ip, mac: null, nome: null, serial: null, hardware: null, fontes: [], portas: [] };
    for (const [k, v] of Object.entries(dados)) if (v && !c[k]) c[k] = v;
    if (fonte && !c.fontes.includes(fonte)) c.fontes.push(fonte);
    porIp.set(ip, c);
  };
  for (const d of dv) junta(d.ip, d, 'dvrip');
  for (const o of on) junta(o.ip, o, 'onvif');

  // quem respondeu ao broadcast mas nao estava na tabela ARP ainda precisa
  // das portas (e o que decide o modelo)
  const portas = new Map([...portasViz,
    ...await sondar([...porIp.keys()].filter(ip => valido(ip) && !portasViz.has(ip)))]);
  for (const [ip, abertas] of portas) {
    const ehCamera = abertas.includes(554) || porIp.has(ip);
    if (!ehCamera) continue;
    junta(ip, { mac: macDoIp.get(ip) || null }, abertas.length ? 'portas' : null);
    porIp.get(ip).portas = abertas;
  }

  return [...porIp.values()].map(c => {
    const cadastrada = (cfg.cameras || []).find(k =>
      k.ip === c.ip || (c.mac && k.mac && normalizaMac(k.mac) === c.mac));
    return Object.assign(c, {
      modelo: palpite(c),
      jaCadastrada: cadastrada ? { id: cadastrada.id, nome: cadastrada.name } : null
    });
  }).sort((a, b) => (!!a.jaCadastrada - !!b.jaCadastrada) || a.ip.localeCompare(b.ip, 'en', { numeric: true }));
}

// --- testar a senha, devolvendo a foto -----------------------------------------
// Uma tentativa por clique, de proposito: varias senhas erradas seguidas
// bloqueiam o usuario em alguns firmwares.
async function testar(cfg, pedido) {
  const cam = {
    id: 'teste', ip: String(pedido.ip || '').trim(), model: pedido.model === 'yoosee' ? 'yoosee' : 'xiongmai',
    user: String(pedido.user || 'admin'), pass: String(pedido.pass || '')
  };
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(cam.ip)) return { ok: false, erro: 'IP inválido' };

  const out = { ok: false, ip: cam.ip, model: cam.model, info: null, foto: null, erro: null };

  // Xiongmai: o login DVRIP diz com precisao se a senha esta errada, antes de
  // gastar 10 s esperando um RTSP recusar.
  if (cam.model === 'xiongmai') {
    const cli = new DvripClient(cam);
    cli.on('error', () => {});
    try {
      await cli.connect();
      const si = await cli.systemInfo().catch(() => null);
      if (si) out.info = { hardware: si.HardWare, firmware: si.SoftWareVersion, serial: si.SerialNo };
    } catch (e) {
      const ret = Number((/Ret=(\d+)/.exec(e.message) || [])[1]);
      out.erro = ret === 203 ? 'senha errada (use a senha do dispositivo no app iCSee, não a da sua conta)'
        : ret === 205 ? 'usuário bloqueado por tentativas erradas — espere alguns minutos e tente de novo'
          : /timeout|ECONNREFUSED|EHOSTUNREACH/.test(e.message) ? 'a câmera não respondeu na porta 34567'
            : e.message;
      return out;
    } finally { try { cli.close(); } catch (_) {} }
  }

  // A foto prova o que importa: com estas credenciais o NVR vai conseguir gravar.
  const r = await foto(cfg, cam);
  if (r.foto) { out.ok = true; out.foto = r.foto.toString('base64'); return out; }
  out.erro = r.erro;
  return out;
}

function foto(cfg, cam) {
  return new Promise((resolve) => {
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin',
      ...rtspInputArgs(cam), '-i', rtspUrl(cam, 1),
      '-frames:v', '1', '-an', '-vf', 'scale=640:-2', '-q:v', '5', '-f', 'mjpeg', 'pipe:1'];
    let proc;
    try { proc = spawn(cfg.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { return resolve({ erro: `ffmpeg não abriu: ${e.message}` }); }
    const partes = []; let err = '';
    const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_) {} }, FOTO_MS);
    proc.stdout.on('data', d => partes.push(d));
    proc.stderr.on('data', d => { err += d; });
    proc.on('error', (e) => { clearTimeout(timer); resolve({ erro: e.message }); });
    proc.on('close', () => {
      clearTimeout(timer);
      const img = Buffer.concat(partes);
      if (img.length > 1000) return resolve({ foto: img });
      resolve({ erro: /401|Unauthorized/i.test(err) ? 'senha errada'
        : /refused|timed out|timeout|No route/i.test(err) ? 'a câmera não respondeu no RTSP (porta 554)'
          : 'não veio imagem da câmera' + (err ? ` (${err.trim().split('\n').pop().slice(0, 120)})` : '') });
    });
  });
}

// --- reencontrar pelo MAC -------------------------------------------------------
// Chamado a cada varredura de presenca, com o que a tabela ARP acabou de ver.
// Duas coisas, ambas sem nenhum pacote extra na rede:
//  - camera sem MAC cadastrado: aprende o MAC do IP dela (cobre as cameras que
//    ja existiam antes deste recurso);
//  - camera com MAC que apareceu em OUTRO IP: o roteador trocou o endereco
//    (queda de luz, DHCP) -- atualiza, e a gravacao volta sozinha.
// Devolve a lista do que mudou; quem chama grava a config e religa o que for.
function reconciliar(cameras, vistos) {
  const mudancas = [];
  const ipDoMac = new Map(), macDoIp = new Map();
  for (const v of vistos || []) { ipDoMac.set(v.mac, v.ip); macDoIp.set(v.ip, v.mac); }
  for (const cam of cameras) {
    const mac = cam.mac ? normalizaMac(cam.mac) : null;
    if (!mac) {
      const aprendido = macDoIp.get(cam.ip);
      if (aprendido) mudancas.push({ id: cam.id, tipo: 'mac', mac: aprendido });
      continue;
    }
    const ipNovo = ipDoMac.get(mac);
    // o IP antigo ainda com o mesmo MAC = nada mudou; so age se o MAC migrou
    if (ipNovo && ipNovo !== cam.ip && macDoIp.get(cam.ip) !== mac) {
      mudancas.push({ id: cam.id, tipo: 'ip', de: cam.ip, para: ipNovo });
    }
  }
  return mudancas;
}

module.exports = { buscar, testar, reconciliar, buscarDvrip, buscarOnvif, normalizaMac };
