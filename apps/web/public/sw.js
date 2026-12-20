const CACHE_PREFIX = 'sipdes-public-';
const CACHE = CACHE_PREFIX + 'v1';
const OFFLINE = '/pwa/offline.html';
const ASSETS = new Map([
  [OFFLINE, ['text/html', 'sha256-yK44+aNrHUBuZUD4Sh4MZCH/GvPGvaS7xAwU7i2FN9c=']],
  ['/pwa/offline.css', ['text/css', 'sha256-GpuujZgSJGsS6xFkXqDNPy5SyvN41TRplQU7lRI+Y2I=']],
  ['/pwa/sipdes-192.png', ['image/png', 'sha256-iUrxEQE+reXZ7CPk+VxO3kLwHNjyQaiJnrDcFeG0OfA=']],
  ['/pwa/sipdes-512.png', ['image/png', 'sha256-JGklZOluB/rCVDZOb+qZMyP//k3k25oyi/TsA/7eegY=']],
]);
const PAGES = new Set([
  '/', '/masuk', '/dashboard/admin', '/dashboard/admin/pegawai', '/dashboard/admin/presensi',
  '/dashboard/admin/izin', '/dashboard/admin/laporan', '/dashboard/admin/akun', '/dashboard/supervisor', '/dashboard/employee',
  '/dashboard/employee/presensi', '/dashboard/employee/izin', '/dashboard/employee/laporan', '/dashboard/employee/profil',
]);

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const assets = await Promise.all([...ASSETS].map(async ([path, [type, integrity]]) => {
      const url = new URL(path, self.location.origin).href;
      const response = await fetch(url, { cache: 'no-store', credentials: 'omit', redirect: 'error', integrity });
      const contentType = response.headers.get('content-type')?.split(';')[0].trim();
      if (!response.ok || response.status !== 200 || response.url !== url || contentType !== type) {
        throw new Error('Invalid public offline asset');
      }
      return [url, response];
    }));
    const cache = await caches.open(CACHE);
    await Promise.all(assets.map(([url, response]) => cache.put(url, response)));
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    await Promise.all((await caches.keys())
      .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (!url.search && ASSETS.has(url.pathname)) {
    event.respondWith((async () => (await (await caches.open(CACHE)).match(request.url)) ?? fetch(request))());
  } else if (request.mode === 'navigate' && PAGES.has(url.pathname)) {
    event.respondWith(fetch(request).catch(async () =>
      (await (await caches.open(CACHE)).match(OFFLINE)) ?? Response.error()));
  }
});
