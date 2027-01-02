import { defineConfig } from '@rsbuild/core';
import tailwind from '@tailwindcss/postcss';

export default defineConfig({
    source: { entry: { wiki: './wiki.ts' } },
    tools: {
        htmlPlugin: false,
        postcss: { postcssOptions: { plugins: [tailwind()] } },
    },
    output: {
        assetPrefix: '/lib/tpl/aislop/dist/',
        filename: { js: '[name].js', css: '[name].css' },
        distPath: { js: '', css: '' },
        target: 'web',
    },
});
