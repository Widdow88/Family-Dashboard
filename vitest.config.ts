import { defineConfig } from 'vitest/config';

// Eigene Test-Konfiguration, damit Vitest nicht das Oberflächen-Verzeichnis (root: 'web') aus vite.config.ts übernimmt.
export default defineConfig({
  root: '.',
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
});
