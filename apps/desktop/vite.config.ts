import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  // The CSP in tauri.conf.json blocks data: addresses, so never inline small files.
  build: { assetsInlineLimit: 0 },
  server: { port: 1420, strictPort: true },
});
