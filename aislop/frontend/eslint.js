import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import hooks from 'eslint-plugin-react-hooks';
import ts from 'typescript-eslint';

export function lint(tsconfigRootDir, project = './tsconfig.json') {
  return defineConfig(
    globalIgnores(['**/dist/', '.data/']),
    js.configs.recommended,
    {
      files: ['**/*.{ts,tsx}'],
      extends: [ts.configs.recommended],
      languageOptions: { parserOptions: { project, tsconfigRootDir } },
      rules: {
        'no-control-regex': 'off',
        '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }],
        '@typescript-eslint/no-floating-promises': 'error',
        '@typescript-eslint/no-misused-promises': 'error',
      },
    },
    {
      files: ['**/*.tsx'],
      rules: {
        '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { attributes: false, properties: false } }],
      },
    },
    {
      files: ['src/client/**/*.{ts,tsx}', 'src/*.{ts,tsx}'],
      plugins: { 'react-hooks': hooks },
      rules: { 'react-hooks/rules-of-hooks': 'error' },
    },
  );
}
