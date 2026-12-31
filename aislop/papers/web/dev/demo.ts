import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'vite';
import tailwind from '@tailwindcss/vite';
import preact from '@preact/preset-vite';

const outDir = '.data/demo';
await build({
  configFile: false,
  plugins: [preact(), tailwind()],
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    target: 'safari16.4', outDir,
    lib: { entry: 'dev/standalone.tsx', name: 'Papers', formats: ['iife'], fileName: () => 'demo.js', cssFileName: 'demo' },
  },
});
const [template, script, style, icon] = await Promise.all([
  readFile('src/client/index.html', 'utf8'),
  readFile(`${outDir}/demo.js`, 'utf8'),
  readFile(`${outDir}/demo.css`, 'utf8'),
  readFile('src/client/public/auth/look/icon.svg', 'base64'),
]);
await mkdir('.data', { recursive: true });
await writeFile('.data/papers.html', template
  .replace(/<link rel="(?:manifest|apple-touch-icon)"[^>]*>/g, '')
  .replace('/auth/look/icon.svg', `data:image/svg+xml;base64,${icon}`)
  .replace('</head>', () => `<style>${style}</style></head>`)
  .replace(/<script .*<\/script>/, () => `<script>${script.replace(/<\/script/gi, '<\\/script')}</script>`));
