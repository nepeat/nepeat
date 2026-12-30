import { fileURLToPath } from 'node:url';
import tailwind from '@tailwindcss/vite';
import { client } from '@aislop/frontend/vite';

const PIXELS = ['ndarray', 'ndarray-lanczos', 'ndarray-pixels'];
const NO_PIXELS = fileURLToPath(new URL('src/client/scan3d/no-pixels.ts', import.meta.url));

export default client('../../dist/client', {
  plugins: [tailwind()],
  resolve: { alias: PIXELS.map((name) => ({ find: new RegExp(`^${name}$`), replacement: NO_PIXELS })) },
  worker: { format: 'es' },
  build: { assetsInlineLimit: 0 },
});
