/** The probe page as one HTML file, to open from any https page or localhost. */
import { client } from '@aislop/frontend/vite';
import type { Plugin } from 'vite';

const single = (): Plugin => ({
  name: 'single-file',
  enforce: 'post',
  generateBundle(_options, bundle) {
    const files = Object.values(bundle);
    const page = files.find(file => file.fileName.endsWith('.html'));
    if (page?.type !== 'asset') this.error('No page was built');
    let html = String(page.source);
    for (const file of files) {
      if (file === page) continue;
      const name = file.fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (file.type === 'chunk') {
        const code = file.code.replaceAll('</script', '<\\/script');
        html = html.replace(new RegExp(`<script[^>]*src="[^"]*${name}"[^>]*></script>`), () => `<script type="module">${code}</script>`);
      } else {
        const style = String(file.source);
        html = html.replace(new RegExp(`<link[^>]*href="[^"]*${name}"[^>]*>`), () => `<style>${style}</style>`);
      }
      delete bundle[file.fileName];
    }
    delete bundle[page.fileName];
    this.emitFile({ type: 'asset', fileName: 'probe-single.html', source: html });
  },
});

export default client('../../dist', {
  base: './',
  plugins: [single()],
  build: {
    target: 'chrome120',
    emptyOutDir: false,
    assetsInlineLimit: () => true,
    modulePreload: false,
    rolldownOptions: { input: 'src/client/probe.html' },
  },
});
