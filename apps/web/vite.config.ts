import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// SECURITY_THREAT_MODEL.md: own scripts only, no HTML built from names.
// 'wasm-unsafe-eval' is added when hashing arrives. frame-ancestors only works as a
// response header, so the host must send it (chosen in Stage 9).
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "require-trusted-types-for 'script'",
].join('; ');

// Added to the built page only: the development server needs inline styles.
const contentSecurityPolicy: Plugin = {
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP },
      injectTo: 'head-prepend',
    },
  ],
};

export default defineConfig({
  plugins: [react(), contentSecurityPolicy],
  // The policy above blocks data: addresses, so never inline small files.
  build: { assetsInlineLimit: 0 },
});
