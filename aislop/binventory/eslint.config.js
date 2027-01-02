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
    files: ['src/**/*.{ts,tsx}'],
    // What Claude is told about a receipt was tested with these words.
    ignores: ['src/server/claude.ts', 'src/server/receipt-reader.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...['Literal[value=%]', 'JSXText[value=%]', 'TemplateElement[value.raw=%]'].map((selector) => ({
        selector: selector.replace('%', String.raw`/\bHouseholds?\b|[a-z,’] households?\b/`),
        message: 'Say "space" where people or assistants read it.',
      }))],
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
);
