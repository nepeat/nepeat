import { client } from '@aislop/frontend/vite';

export default client('../../dist', {
  base: './',
  build: {
    target: 'chrome120',
    rolldownOptions: { input: { index: 'src/client/index.html', probe: 'src/client/probe.html' } },
  },
});
