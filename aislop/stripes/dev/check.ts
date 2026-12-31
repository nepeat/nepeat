import { spawn } from 'node:child_process';
import { changedPages, git } from '@aislop/frontend/shots/git';

const changed = process.argv.includes('--all') ? [] : changedPages(git('merge-base', 'HEAD', 'origin/master'));
const onlyTests = changed.length > 0 && changed.every(file => /^test\/[\w.-]+\.test\.ts$/.test(file));
const tests = onlyTests ? changed : [];
console.log(onlyTests ? `Only changed tests: ${tests.join(', ')}` : 'All unit and browser tests; none omitted.');

function run(command: string, ...args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(`node_modules/.bin/${command}`, args, { stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => {
      if (code !== 0) process.exitCode = 1;
      resolve();
    });
  });
}

await Promise.all([run('tsc', '--noEmit'), run('eslint', '.', '--max-warnings', '0'), run('vitest', 'run', ...tests)]);
