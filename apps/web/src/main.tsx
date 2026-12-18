import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
function App() {
  const [status,setStatus] = useState('Memeriksa API…');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/health',{signal:controller.signal}).then(async response => {
      if (!response.ok) throw new Error('HTTP error');
      const data: unknown = await response.json();
      if (typeof data !== 'object' || data === null || !('status' in data) || data.status !== 'ok') throw new Error('Invalid response');
      setStatus('API terhubung');
    }).catch(() => { if (!controller.signal.aborted) setStatus('API tidak tersedia'); });
    return () => controller.abort();
  },[]);
  return <main><h1>SIPDES V2</h1><p>Development foundation</p><p role="status">{status}</p></main>;
}
createRoot(document.getElementById('root')!).render(<App />);
