import { defineConfig } from 'vite';
import { listPackages } from './dev/licenses.js';

export default defineConfig({
  root: 'src/splash',
  base: '/splash/',
  plugins: [listPackages().main],
  build: {
    outDir: '../../dist/splash',
    emptyOutDir: true,
    assetsDir: '',
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    target: 'safari16.4',
    rolldownOptions: { output: { keepNames: true } },
  },
});
