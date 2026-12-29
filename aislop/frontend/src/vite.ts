import preact from '@preact/preset-vite';
import { defineConfig, mergeConfig, type UserConfig } from 'vite';

export function client(outDir: string, config: UserConfig) {
  return defineConfig(mergeConfig({
    root: 'src/client',
    plugins: [preact()],
    build: { outDir, emptyOutDir: true, target: 'safari16.4' },
  }, config));
}
