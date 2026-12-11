import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'apps/*/src/**/*.test.{ts,tsx}',
      'packages/*/src/**/*.test.{ts,tsx}',
      'services/*/src/**/*.test.ts',
    ],
    environment: 'jsdom',
    setupFiles: ['./apps/web/src/test/setup.ts'],
  },
});
