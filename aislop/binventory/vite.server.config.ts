import { defineConfig } from 'vite';

export default defineConfig({
  ssr: { noExternal: true },
  build: {
    ssr: true,
    outDir: 'dist/server',
    emptyOutDir: true,
    copyPublicDir: false,
    target: 'node24',
    rollupOptions: {
      input: {
        main: 'src/server/main.ts',
        backup: 'src/server/backup.ts',
        restore: 'src/server/restore.ts',
        'script-worker': 'src/server/script-worker.ts',
        users: 'src/server/users-command.ts',
        'label-font': 'src/server/label-font-command.ts',
      },
    },
  },
});
