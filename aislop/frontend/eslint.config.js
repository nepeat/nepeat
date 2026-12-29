import { lint } from './eslint.js';

export default lint(import.meta.dirname, './tsconfig.check.json');
