'use strict';
// Controles das cameras: PTZ, luz branca, volume, reiniciar e conversa (microfone
// do navegador -> alto-falante).
//   Xiongmai -> DVRIP (tudo)
//   Yoosee   -> ONVIF (so movimento e reiniciar; nao expoe luz/volume/audio)
const { DvripClient, pcm16ToAlaw } = require('./dvrip');
const { OnvifClient } = require('./onvif');

const PTZ_COMMANDS = new Set([
  'DirectionUp', 'DirectionDown', 'DirectionLeft', 'DirectionRight',
  'DirectionLeftUp', 'DirectionLeftDown', 'DirectionRightUp', 'DirectionRightDown',
  'ZoomTile', 'ZoomWide', 'GotoPreset', 'SetPreset', 'ClearPreset'
]);
const LIGHT_MODES = new Set(['Auto', 'KeepOpen', 'Close', 'Timing', 'Intelligent']);

// Para onde cada comando manda a camera, em velocidade ONVIF (-1..1).
const VELOCITY = {
  DirectionUp: { y: 1 }, DirectionDown: { y: -1 },
  DirectionLeft: { x: -1 }, DirectionRight: { x: 1 },
  DirectionLeftUp: { x: -1, y: 1 }, DirectionLeftDown: { x: -1, y: -1 },
  DirectionRightUp: { x: 1, y: 1 }, DirectionRightDown: { x: 1, y: -1 },
  ZoomTile: { z: 1 }, ZoomWide: { z: -1 }
};

const NO_ONVIF_MS = 30000; // camera fora do ar: nao reabre a busca a cada clique

const httpError = (status, msg) => Object.assign(new Error(msg), { status });
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v) || 0)));

// Espelha o comando quando o D-pad da camera responde ao contrario (ver
// invertPan/invertTilt na config). "DirectionLeftDown" -> "DirectionRightUp".
function aimed(command, cam) {
  if (!/^Direction/.test(command)) return command;
  let d = command.slice('Direction'.length);
  if (cam.invertTilt) d = d.replace(/Up|Down/, m => (m === 'Up' ? 'Down' : 'Up'));
  if (cam.invertPan) d = d.replace(/Left|Right/, m => (m === 'Left' ? 'Right' : 'Left'));
  return 'Direction' + d;
}

class Controls {
  constructor(getConfig, log) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.clients = new Map();   // camId -> { key, ready }   (DVRIP)
    this.onvif = new Map();     // camId -> { key, ready, failedAt }
    this.abilities = new Map(); // camId -> { ptz, light, volume, talk }
  }

  _cam(id) {
    const cam = this.getConfig().cameras.find(c => c.id === id);
    if (!cam) throw httpError(404, 'camera inexistente');
    return cam;
  }

  _xiongmai(id) {
    const cam = this._cam(id);
    if (cam.model !== 'xiongmai') throw httpError(400, 'este controle so existe nas cameras Xiongmai');
    return cam;
  }

  // Uma conexao DVRIP por camera, reaberta se cair ou se as credenciais mudarem.
  _client(cam) {
    const key = [cam.ip, cam.user, cam.pass].join('|');
    const cur = this.clients.get(cam.id);
    if (cur && cur.key === key) return cur.ready;
    if (cur) cur.ready.then(c => c.close(), () => {});
    const client = new DvripClient(cam);
    const entry = { key, ready: client.connect().then(() => client) };
    const drop = () => { if (this.clients.get(cam.id) === entry) this.clients.delete(cam.id); };
    client.on('close', drop);
    client.on('error', () => {});
    entry.ready.catch(drop);
    this.clients.set(cam.id, entry);
    return entry.ready;
  }

  // ONVIF: guarda a descoberta (porta, perfil) e tambem o fracasso, para uma
  // camera desligada nao custar uma varredura a cada tela aberta.
  _onvifClient(cam) {
    const key = [cam.ip, cam.user, cam.pass].join('|');
    const cur = this.onvif.get(cam.id);
    if (cur && cur.key === key) {
      if (!cur.failedAt || Date.now() - cur.failedAt > NO_ONVIF_MS) return cur.ready;
      return Promise.reject(cur.error);
    }
    const client = new OnvifClient(cam);
    const entry = { key, ready: client.connect(), failedAt: 0, error: null };
    entry.ready.catch((e) => { entry.failedAt = Date.now(); entry.error = e; });
    this.onvif.set(cam.id, entry);
    return entry.ready;
  }

  async info(id) {
    const cam = this._cam(id);
    const cached = this.abilities.get(id);
    let ab = cached;

    if (cam.model === 'yoosee') {
      const o = await this._onvifClient(cam);
      if (!ab) { ab = { ptz: await o.hasPtz(), light: false, volume: false, talk: false }; this.abilities.set(id, ab); }
      if (!ab.ptz) return { supported: false };
      return { supported: true, abilities: ab, invert: { pan: cam.invertPan, tilt: cam.invertTilt } };
    }

    const c = await this._client(cam);
    if (!ab) {
      const f = await c.getAbility('SystemFunction');
      const other = f.OtherFunction || {};
      ab = {
        ptz: !!other.SupportPTZDirectionControl,
        light: !!other.SupportCameraWhiteLight,
        volume: !!other.SupportSetVolume,
        talk: !!other.SupportTwoWayVoiceTalk || !!(f.PreviewFunction || {}).Talk
      };
      this.abilities.set(id, ab);
    }
    if (!ab.ptz && !ab.light && !ab.volume && !ab.talk) return { supported: false };
    const out = { supported: true, abilities: ab, invert: { pan: cam.invertPan, tilt: cam.invertTilt } };
    if (ab.light) out.light = await c.getConfig('Camera.WhiteLight');
    if (ab.volume) out.volume = (await c.getConfig('fVideo.Volume'))[0].LeftVolume;
    return out;
  }

  // action 'start' comeca a mover; 'stop' para. Presets usam o numero em preset.
  async ptz(id, { command, action = 'start', step = 5, preset } = {}) {
    if (!PTZ_COMMANDS.has(command)) throw httpError(400, 'comando PTZ invalido');
    const cam = this._cam(id);
    const isPreset = /Preset$/.test(command);
    const cmd = aimed(command, cam);
    if (cam.model === 'yoosee') return this._ptzOnvif(cam, cmd, { action, step, preset, isPreset });
    const c = await this._client(cam);
    await c.ptz(cmd, {
      step: clamp(step, 1, 8),
      preset: isPreset ? clamp(preset, 1, 255) : (action === 'stop' ? -1 : 65535)
    });
  }

  async _ptzOnvif(cam, command, { action, step, preset, isPreset }) {
    const o = await this._onvifClient(cam);
    if (isPreset) {
      const n = String(clamp(preset, 1, 255));
      if (command === 'GotoPreset') return o.gotoPreset(n);
      if (command === 'SetPreset') return o.setPreset(n);
      return o.clearPreset(n);
    }
    if (action === 'stop') return o.stop();
    const v = VELOCITY[command];
    if (!v) throw httpError(400, 'comando PTZ invalido');
    const speed = clamp(step, 1, 8) / 8;
    return o.move({ x: (v.x || 0) * speed, y: (v.y || 0) * speed, z: (v.z || 0) * speed });
  }

  async setLight(id, { mode, brightness } = {}) {
    if (mode != null && !LIGHT_MODES.has(mode)) throw httpError(400, 'modo de luz invalido');
    const c = await this._client(this._xiongmai(id));
    const light = await c.getConfig('Camera.WhiteLight');
    if (mode != null) light.WorkMode = mode;
    if (brightness != null) light.Brightness = clamp(brightness, 0, 100);
    await c.setConfig('Camera.WhiteLight', light);
    this.log('ctrl', `luz ${id}: ${light.WorkMode} ${light.Brightness}%`);
    return light;
  }

  async setVolume(id, volume) {
    const c = await this._client(this._xiongmai(id));
    const vol = await c.getConfig('fVideo.Volume');
    vol[0].LeftVolume = vol[0].RightVolume = clamp(volume, 0, 100);
    await c.setConfig('fVideo.Volume', vol);
    return vol[0].LeftVolume;
  }

  async reboot(id) {
    const cam = this._cam(id);
    this.log('ctrl', `reiniciando camera ${id}`);
    if (cam.model === 'yoosee') {
      const o = await this._onvifClient(cam);
      await o.reboot();
      this.onvif.delete(id);
      return;
    }
    const c = await this._client(cam);
    await c.reboot();
    this.clients.delete(id);
  }

  // Conversa: conexao propria (a camera aceita um talk por vez). Recebe PCM 16 bits 8 kHz mono.
  async openTalk(id) {
    const client = new DvripClient(this._xiongmai(id));
    client.on('error', () => {});
    await client.connect();
    try { await client.startTalk(); } catch (e) { client.close(); throw e; }
    return {
      send: (pcm) => client.sendTalk(pcm16ToAlaw(pcm)),
      close: () => client.close()
    };
  }

  // Camera editada/removida: esquece o que foi descoberto dela.
  forget(id) {
    const cur = this.clients.get(id);
    if (cur) { cur.ready.then(c => c.close(), () => {}); this.clients.delete(id); }
    this.onvif.delete(id);
    this.abilities.delete(id);
  }

  closeAll() {
    for (const { ready } of this.clients.values()) ready.then(c => c.close(), () => {});
    this.clients.clear();
    this.onvif.clear();
    this.abilities.clear();
  }
}

module.exports = Controls;
