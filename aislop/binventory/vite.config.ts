import { fileURLToPath } from 'node:url';
import tailwind from '@tailwindcss/vite';
import { client } from '@aislop/frontend/vite';
import { listPackages } from './dev/licenses.js';

const PIXELS = ['ndarray', 'ndarray-lanczos', 'ndarray-pixels'];
const NO_PIXELS = fileURLToPath(new URL('src/client/scan3d/no-pixels.ts', import.meta.url));

const packages = listPackages();

export default client('../../dist/client', {
  plugins: [tailwind(), packages.main],
  resolve: { alias: PIXELS.map((name) => ({ find: new RegExp(`^${name}$`), replacement: NO_PIXELS })) },
  worker: { format: 'es', plugins: packages.worker },
  build: { assetsInlineLimit: 0 },
});
