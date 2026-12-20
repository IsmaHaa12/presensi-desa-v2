/// <reference types="vite/client" />
import { useEffect, useState } from 'react';

export function PwaUpdate() {
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    if (!import.meta.env.PROD || !window.isSecureContext || !('serviceWorker' in navigator)) return;
    const lifecycle = new AbortController();
    const { signal } = lifecycle;
    void navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).then((registration) => {
      if (signal.aborted) return;
      const sync = () => setWaiting(Boolean(navigator.serviceWorker.controller && registration.waiting));
      function watch() {
        registration.installing?.addEventListener('statechange', sync, { signal });
        sync();
      }
      registration.addEventListener('updatefound', watch, { signal });
      navigator.serviceWorker.addEventListener('controllerchange', sync, { signal });
      watch();
    }).catch(() => { /* The online workspace remains available. */ });
    return () => lifecycle.abort();
  }, []);

  return waiting ? <aside className="update-banner" aria-label="Pembaruan aplikasi">
    Pembaruan tersedia. Simpan pekerjaan, tutup semua jendela SIPDES, lalu buka kembali.
  </aside> : null;
}
