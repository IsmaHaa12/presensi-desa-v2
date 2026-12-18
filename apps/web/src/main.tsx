import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { healthResponseSchema } from '@sipdes/contracts';

function App() {
  const [status, setStatus] = useState('Memeriksa API…');

  useEffect(() => {
    const controller = new AbortController();

    fetch('/api/health', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Request failed');
        healthResponseSchema.parse(await response.json());
        setStatus('API terhubung');
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('API tidak tersedia');
      });

    return () => controller.abort();
  }, []);

  return <main><h1>SIPDES V2</h1><p role="status">{status}</p></main>;
}

createRoot(document.getElementById('root')!).render(<App />);
