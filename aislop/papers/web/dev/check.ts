import { spawn } from 'node:child_process';
import { globSync } from 'node:fs';
import { changedPages, git } from '@aislop/frontend/shots/git';
import { affected } from './affected.js';

const inCI = process.argv.includes('--browser');
const base = inCI ? 'HEAD^1' : git('merge-base', 'HEAD', 'origin/master');
const files = changedPages(base);
const tests = globSync('test/**/*.test.ts').sort();
const available = tests.filter(file => file.endsWith('-browser.test.ts'));
const selected = affected(files, available);
const named = inCI ? [] : process.argv.slice(2).map(name => `test/${name}-browser.test.ts`);
for (const test of named) if (!available.includes(test)) throw new Error(`No such browser test: ${test}`);
const run = new Set(named.length ? [...named, ...files.filter(file => available.includes(file))] : selected);
const omitted = available.filter(file => !run.has(file));
console.log(`Browser files: ${run.size}/${available.length}. Omitted: ${omitted.map(file => file.slice(5, -16)).join(', ') || 'none'}.`);

function check(command: string, ...args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(`node_modules/.bin/${command}`, args, { stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => {
      if (code !== 0) process.exitCode = 1;
      resolve();
    });
  });
}

if (inCI) {
  if (!process.env.SLICE) throw new Error('Missing browser slice');
  if (run.size) await check('vitest', 'run', '--project', `browser ${process.env.SLICE}`, ...run);
} else {
  console.log('All pure tests; WebKit, the offline demo and HTTP exercise run in CI.');
  await Promise.all([
    check('tsc', '--noEmit'),
    check('eslint', '.', '--max-warnings', '0'),
    check('vitest', 'run', ...tests.filter(file => !omitted.includes(file))),
  ]);
}
