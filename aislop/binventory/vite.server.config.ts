import { defineConfig } from 'vite';
import { listPackages } from './dev/licenses.js';

export default defineConfig({
  plugins: [listPackages().main],
  ssr: { noExternal: true, external: ['@napi-rs/canvas'] },
  build: {
    ssr: true,
    outDir: 'dist/server',
    emptyOutDir: true,
    copyPublicDir: false,
    target: 'node24',
    rollupOptions: {
      input: {
        main: 'src/server/main.ts',
        'assistant-photos': 'src/server/assistant-photos.ts',
        'unifi-worker': 'src/server/unifi-worker.ts',
        backup: 'src/server/backup.ts',
        restore: 'src/server/restore.ts',
        'script-worker': 'src/server/script-worker.ts',
        users: 'src/server/users-command.ts',
        'label-font': 'src/server/label-font-command.ts',
      },
    },
  },
});
