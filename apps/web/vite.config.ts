import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

// In development the PWA calls the coordinator through this proxy, so the
// browser only ever talks to one origin (the same shape as HTTPS staging).
// /chain/koios-preprod is a plain pass-through to Koios's public Cardano
// preprod API, which browsers may not call directly (no CORS). The app reads
// the trip seals from the chain through it and checks every answer itself
// (src/audit/chainSeal.ts). `vite preview` uses the same proxies.
export default defineConfig({
  plugins: [react()],
  // Shown next to the logo.
  define: { __APP_VERSION__: JSON.stringify(version) },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/chain/koios-preprod': {
        target: 'https://preprod.koios.rest',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/chain\/koios-preprod/, '/api/v1'),
      },
    },
  },
});