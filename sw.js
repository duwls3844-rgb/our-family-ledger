const CACHE = 'our-family-ledger-v46';

const CORE = [
  './',
  './index.html',
  './styles.css',
  './styles.css?v=46',
  './app.js',
  './app.js?v=46',
  './excel-import.js?v=40',
  './config.js',
  './seed-data.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) {
    return cache.addAll(CORE);
  }).then(function () {
    return self.skipWaiting();
  }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (key) { return key !== CACHE; })
      .map(function (key) { return caches.delete(key); }));
  }).then(function () {
    return self.clients.claim();
  }));
});

self.addEventListener('fetch', function (event) {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(function () {
      return caches.match('./index.html');
    }));
    return;
  }

  event.respondWith(caches.match(request).then(function (cached) {
    return cached || fetch(request).then(function (response) {
      const copy = response.clone();
      caches.open(CACHE).then(function (cache) { cache.put(request, copy); });
      return response;
    });
  }));
});

self.addEventListener('push', function(event) {
  let message = {};
  try { message = event.data ? event.data.json() : {}; } catch (_) {}
  const title = typeof message.title === 'string' ? message.title.slice(0,100) : '우리집 가계부';
  const body = typeof message.body === 'string' ? message.body.slice(0,300) : '가계부에 새로운 알림이 있어요!';
  event.waitUntil(self.registration.showNotification(title, {body, icon:'./icons/icon-192.png'}));
});
self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({type:'window', includeUncontrolled:true}).then(function(windows) {
    const home = new URL('./', self.registration.scope).href;
    const existing = windows.find(function(client) { return client.url.startsWith(home); });
    return existing ? existing.focus() : self.clients.openWindow(home);
  }));
});





