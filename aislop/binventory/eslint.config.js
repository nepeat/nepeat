import { defineConfig } from 'eslint/config';
import { lint } from '@aislop/frontend/eslint';

export default defineConfig(
  lint(import.meta.dirname, ['./tsconfig.json', './src/client/tsconfig.json', './src/splash/tsconfig.json', './bench/tsconfig.json']),
  {
    files: ['nix/*.mjs'],
    languageOptions: { globals: { Buffer: 'readonly', process: 'readonly' } },
  },
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      'prefer-const': 'off',
    },
  },
  {
    files: ['src/client/printing/picture.ts'],
    rules: { 'react-hooks/rules-of-hooks': 'off' },
  },
  {
    files: ['test/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_$', varsIgnorePattern: '^_$', ignoreRestSiblings: true }],
    },
  },
  {
    name: 'Vitest awaits onAfterRunTask despite its void base signature',
    files: ['test/slice.ts'],
    rules: {
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { inheritedMethods: false } }],
    },
  },
);
