import { defineConfig } from 'eslint/config';
import { lint } from '@aislop/frontend/eslint';

export default defineConfig(
  lint(import.meta.dirname),
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true, argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { attributes: false, properties: false } }],
    },
  },
);
