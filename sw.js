const CACHE = 'songbook-cache-v1';
const ASSETS = ['./', './index.html', './styles.css', './src/app.js', './manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
});

self.addEventListener('fetch', (event) => {
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request).then((resp) => {
      const clone = resp.clone();
      caches.open(CACHE).then((cache) => cache.put(event.request, clone));
      return resp;
    }).catch(() => caches.match('./index.html')))
  );
});
