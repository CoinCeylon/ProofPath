import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development the PWA calls the coordinator through this proxy, so the
// browser only ever talks to one origin (the same shape as HTTPS staging).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8787',
    },
  },
});
