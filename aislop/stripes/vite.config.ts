/** The app as one HTML file, which also works opened from the disk. */
import { client } from '@aislop/frontend/vite';
import tailwind from '@tailwindcss/vite';
import './dev/build.js';
import type { Plugin } from 'vite';

const single = (): Plugin => ({
  name: 'single-file',
  enforce: 'post',
  generateBundle(_options, bundle) {
    const files = Object.values(bundle);
    const built = files.find(file => file.fileName.endsWith('.html'));
    if (built?.type !== 'asset') this.error('No page was built');
    let html = String(built.source);
    for (const file of files) {
      if (file === built) continue;
      const name = file.fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (file.type === 'chunk') {
        const code = file.code.replaceAll('</script', '<\\/script').replace(/__VITE_PRELOAD__\w*/g, 'undefined');
        html = html.replace(new RegExp(`<script[^>]*src="[^"]*${name}"[^>]*></script>`), () => `<script type="module">${code}</script>`);
      } else {
        const style = String(file.source);
        html = html.replace(new RegExp(`<link[^>]*href="[^"]*${name}"[^>]*>`), () => `<style>${style}</style>`);
      }
      delete bundle[file.fileName];
    }
    built.source = html;
  },
});

export default client('../../dist', {
  base: './',
  plugins: [tailwind(), single()],
  build: {
    target: 'chrome120',
    assetsInlineLimit: () => true,
    modulePreload: false,
    cssCodeSplit: false,
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
