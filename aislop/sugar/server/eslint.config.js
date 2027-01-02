import { defineConfig } from 'eslint/config';
import { lint } from '@aislop/frontend/eslint';

export default defineConfig(lint(import.meta.dirname, ['./tsconfig.json']));
