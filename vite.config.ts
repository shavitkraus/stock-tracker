import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Plugin } from 'vite';

// On GitHub Pages the site is served from /<repo>/. The deploy workflow sets BASE_PATH
// from the repository name; local dev and preview use '/'.
const base = process.env.BASE_PATH ?? '/';
const version = (JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }).version;

/**
 * Dev server only: keeps the copy of the test data that `?save=copy` sends and `?load=copy` reads
 * (src/dev/loadCopy.ts). Only the app's own page may write, only to this git-ignored file.
 */
const localCopy = (): Plugin => ({
  name: 'local-copy',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use('/__local-copy', (req, res) => {
      const chunks: Buffer[] = [];
      const refuse = () => {
        res.statusCode = 403;
        res.end();
      };
      if (req.method !== 'POST' || !/^(\w+\.)?localhost(:\d+)?$/.test(req.headers.host ?? '') || req.headers.origin !== `http://${req.headers.host}`) return refuse();
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        // How the last `?load=copy` ended, in whichever browser it was opened.
        if (req.url === '/result' && body.length < 2000) {
          server.config.logger.info(`[local-copy] ${body.toString('utf8')}`);
          writeFileSync(new URL('./test-results/local-copy/last-load.json', import.meta.url), body);
          return res.end();
        }
        if (body.subarray(0, 15).toString('latin1') !== 'SQLite format 3') return refuse();
        const dir = new URL('./test-results/local-copy/', import.meta.url);
        mkdirSync(dir, { recursive: true });
        writeFileSync(new URL('data.sqlite', dir), body);
        res.end(String(body.length));
      });
    });
  },
});

export default defineConfig({
  base,
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [react(), tailwindcss(), localCopy()],
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  test: {
    include: ['src/**/*.test.ts', 'scripts/**/*.test.mjs'],
  },
});
