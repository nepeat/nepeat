import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src/client',
  plugins: [preact(), {
    name: 'invented-papers',
    async configureServer(server) {
      const { middleware } = await import('./dev/server.js');
      server.middlewares.use(middleware());
    },
  }],
  build: { outDir: '../../dist', emptyOutDir: true, target: 'safari16.4' },
});
