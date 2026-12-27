import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src/splash',
  base: '/splash/',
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
