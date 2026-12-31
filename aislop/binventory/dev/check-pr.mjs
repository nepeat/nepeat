import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { env } from 'node:process';
import { prChecks } from './selection.ts';

const diff = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', 'HEAD^1', 'HEAD'], { encoding: 'utf8' });
const app = 'aislop/binventory/';
const paths = diff.split('\0').filter(Boolean);
const changed = paths.filter((path) => path.startsWith(app)).map((path) => path.slice(app.length));
if (changed.length && paths.length === changed.length && changed.every(existsSync)) {
  const plan = prChecks(changed);
  const outputs = Object.entries(plan ?? {}).map(([key, value]) => `${key}=${Array.isArray(value) ? JSON.stringify(value) : value}`);
  if (plan || changed.every((file) => /^(src\/client|test)\/[\w./-]+\.(tsx?|css)$/.test(file))) outputs.push('image=false');
  if (outputs.length) appendFileSync(env.GITHUB_OUTPUT, `${outputs.join('\n')}\n`);
}
