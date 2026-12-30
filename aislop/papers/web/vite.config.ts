import tailwind from '@tailwindcss/vite';
import { client } from '@aislop/frontend/vite';

export default client('../../dist', {
  plugins: [tailwind(), {
    name: 'invented-papers',
    async configureServer(server) {
      const { middleware } = await import('./dev/server.js');
      server.middlewares.use(middleware());
    },
  }],
});
