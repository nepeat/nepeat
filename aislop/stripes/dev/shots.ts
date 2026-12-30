import { join } from 'node:path';
import { git, parting } from '@aislop/frontend/shots/git';
import { run } from '@aislop/frontend/shots/run';
import { options } from '@aislop/frontend/shots/shot-options';
import { build, serve, SITE } from './site.js';
import { areas, pages, tours } from './tours.js';

const args = process.argv.slice(2);
// A base from before the app existed cannot be built, so only the current screens are drawn.
if (!git('ls-tree', options(args).base ?? parting(), '--', 'package.json')) args.push('--demo');

await run({
  areas, pages, tours,
  out: () => '.data/shots',
  help: `  pnpm run shots settings,codes.sheet
  pnpm run shots imager --devices closed,desktop`,
  buildBefore: (cwd, output) => build(output, cwd),
  start(files, list) {
    const current = join(files, 'site');
    build(current);
    let root = current;
    return {
      url: SITE,
      show: before => { root = before ?? current; },
      steps: list.shots.map(step => ({
        ...step,
        async prepare(page) {
          await serve(page, () => root);
          await step.prepare?.(page);
        },
      })),
    };
  },
}, args);
