import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const localServer = {
  host: '127.0.0.1',
  strictPort: true,
  proxy: { '/api': 'http://127.0.0.1:3000' },
  headers: { 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' },
};

const contentPolicy = "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'";

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'production-content-security-policy',
      apply: 'build',
      transformIndexHtml: () => [{
        tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: contentPolicy },
        injectTo: 'head-prepend',
      }],
    },
  ],
  server: { ...localServer, port: 5173 },
  preview: {
    ...localServer,
    port: 4173,
    headers: { ...localServer.headers, 'Content-Security-Policy': `${contentPolicy}; frame-ancestors 'none'` },
  },
});
