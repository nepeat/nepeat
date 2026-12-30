import { client } from '@aislop/frontend/vite';
import './dev/build.js';

export default client('../../dist', {
  base: './',
  build: {
    target: 'chrome120',
    rolldownOptions: { input: { index: 'src/client/index.html', probe: 'src/client/probe.html' } },
  },
});
