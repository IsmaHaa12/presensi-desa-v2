import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const localServer = {
  host: '127.0.0.1',
  strictPort: true,
  proxy: { '/api': 'http://127.0.0.1:3000' },
};

export default defineConfig({
  plugins: [react()],
  server: { ...localServer, port: 5173 },
  preview: { ...localServer, port: 4173 },
});
