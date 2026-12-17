'use strict';
// Service worker do painel remoto: existe para os avisos chegarem com o app
// fechado. Nao guarda nada em cache -- painel de camera com tela velha engana.
//
// A foto do alerta mora no servidor de casa (outra origem), e o aviso chega
// quando ninguem tem o app aberto para perguntar o endereco. Por isso a pagina
// deixa o endereco da API guardado no Cache, que o worker le aqui.
const CONFIG = 'nvr-config';

async function apiBase() {
  try {
    const c = await caches.open(CONFIG);
    const r = await c.match('/api-base');
    return r ? (await r.text()).replace(/\/$/, '') : '';
  } catch (_) { return ''; }
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let d = {};
    try { d = e.data ? e.data.json() : {}; }
    catch (_) { d = { titulo: 'Câmeras de casa', corpo: e.data ? e.data.text() : '' }; }
    const base = await apiBase();
    await self.registration.showNotification(d.titulo || 'Câmeras de casa', {
      body: d.corpo || '',
      icon: '/icon-180.png',
      badge: '/icon-180.png',
      image: d.snapUrl && base ? base + d.snapUrl : undefined,
      // uma tag por tipo+camera: alerta novo troca o anterior em vez de empilhar
      tag: `${d.tipo || 'nvr'}-${d.camId || 'casa'}`,
      renotify: true,
      timestamp: d.t || Date.now(),
      data: { url: '/#alertas', id: d.id || null },
      requireInteraction: d.tipo === 'person'
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const alvo = (e.notification.data && e.notification.data.url) || '/#alertas';
  e.waitUntil((async () => {
    const abertas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of abertas) {
      if ('focus' in c) { if (c.navigate) await c.navigate(alvo).catch(() => {}); return c.focus(); }
    }
    if (self.clients.openWindow) return self.clients.openWindow(alvo);
  })());
});
