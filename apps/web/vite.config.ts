import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { attachSignaling } from '../../services/signaling/src/attach.ts';

const signalingOrigin =
  process.env.VITE_SIGNALING_URL && new URL(process.env.VITE_SIGNALING_URL).origin;

// SECURITY_THREAT_MODEL.md: own scripts only, no HTML built from names.
// 'wasm-unsafe-eval' lets the hashing code (WebAssembly) run, and nothing else.
// frame-ancestors only works as a
// response header, so the host must send it (chosen in Stage 9).
const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  // 'self' covers a signaling server on the same host; another one is named here.
  ["connect-src 'self'", signalingOrigin].filter(Boolean).join(' '),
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

// The development and preview servers run the signaling service themselves.
const signaling: Plugin = {
  name: 'signaling',
  configureServer: (server) => void (server.httpServer && attachSignaling(server.httpServer)),
  configurePreviewServer: (server) => void attachSignaling(server.httpServer),
};

export default defineConfig({
  plugins: [react(), contentSecurityPolicy, signaling],
  // The policy above blocks data: addresses, so never inline small files.
  build: { assetsInlineLimit: 0 },
});
