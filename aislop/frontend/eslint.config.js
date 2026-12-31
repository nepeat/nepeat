import { defineConfig } from 'eslint/config';
import { lint } from './eslint.js';

export default defineConfig(
  lint(import.meta.dirname, './tsconfig.check.json'),
  {
    name: 'Vitest awaits onAfterRunTask despite its void base signature',
    files: ['test/slice.ts'],
    rules: {
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { inheritedMethods: false } }],
    },
  },
);
