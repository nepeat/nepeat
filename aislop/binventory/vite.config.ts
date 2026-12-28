import { fileURLToPath } from 'node:url';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

const PIXELS = ['ndarray', 'ndarray-lanczos', 'ndarray-pixels'];
const NO_PIXELS = fileURLToPath(new URL('src/client/scan3d/no-pixels.ts', import.meta.url));

export default defineConfig({
  root: 'src/client',
  plugins: [preact()],
  resolve: { alias: PIXELS.map((name) => ({ find: new RegExp(`^${name}$`), replacement: NO_PIXELS })) },
  worker: { format: 'es' },
  build: {
    outDir: '../../dist/client',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    target: 'safari16.4',
  },
});
