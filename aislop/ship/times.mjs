import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { realTools, tagIn } from '../binventory/dev/ship.ts';

const { tools, close } = realTools();
const git = async (...args) => (await tools.run('git', args)).trim();
const state = join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'binventory-ship');
const shared = ['aislop/frontend/src', 'aislop/frontend/package.json', 'aislop/frontend/tsconfig.json',
  'aislop/package.json', 'aislop/pnpm-workspace.yaml', 'aislop/pnpm-lock.yaml'];
const minutes = (seconds) => Math.round(seconds / 6) / 10;

async function times(app) {
  const pin = `argocd/sea1/${app}/kustomization.yaml`;
  const path = join(state, `${app}-deployments.json`);
  const history = JSON.parse(await tools.run('kubectl', ['-n', 'argocd', 'get', 'application', `nepeat-${app}`,
    '-o', 'jsonpath={.status.history}']));
  const entries = new Map();
  try {
    for (const [sha, seconds] of JSON.parse(readFileSync(path, 'utf8'))) entries.set(sha, seconds);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  for (const { revision, deployedAt } of history) {
    const tag = tagIn(await git('show', `${revision}:${pin}`));
    if (!tag) continue;
    const sha = await git('rev-parse', '--verify', `${tag.slice(4)}^{commit}`);
    entries.set(sha, Math.min(entries.get(sha) ?? Infinity, Date.parse(deployedAt) / 1000));
  }
  const rollouts = [...entries].sort((a, b) => a[1] - b[1]);
  writeFileSync(`${path}.${process.pid}`, JSON.stringify(rollouts), { mode: 0o600 });
  renameSync(`${path}.${process.pid}`, path);
  const inputs = app === 'papers'
    ? ['Cargo.*', 'crates', 'dev/fetch.sh', 'web/src', 'web/dev', 'web/package.json', 'web/vite.config.ts', 'web/tsconfig.json']
    : ['src', 'migrations', 'package.json', 'tsconfig.json', 'vite.*'];
  const paths = [...shared, ...[...inputs, 'Dockerfile*'].map(p => `aislop/${app}/${p}`)];
  const log = await git('log', '--first-parent', '-100', '--format=%H %ct', 'origin/master', '--', ...paths);
  const samples = [];
  const pending = [];
  for (const line of log.split('\n')) {
    const [sha, merged] = line.split(' ');
    if (+merged < rollouts[0][1] && await contains(rollouts[0][0], sha)) break;
    const deploy = rollouts.findLastIndex(([, time]) => time < +merged);
    let i = Math.max(0, deploy + 1);
    while (i < rollouts.length && !(await contains(rollouts[i][0], sha))) i++;
    if (i === rollouts.length) pending.push(sha.slice(0, 9));
    else samples.push(rollouts[i][1] - merged);
    if (samples.length === 20) break;
  }
  samples.sort((a, b) => a - b);
  const n = samples.length;
  if (!n) throw new Error(`No ${app} releases with a known preceding deployment`);
  return { app, n, median: minutes((samples[Math.floor((n - 1) / 2)] + samples[Math.floor(n / 2)]) / 2),
    p90: minutes(samples[Math.ceil(n * 0.9) - 1]), pending };
}

async function contains(newer, older) {
  return (await git('merge-base', newer, older)) === older;
}

try {
  mkdirSync(state, { recursive: true, mode: 0o700 });
  await git('fetch', '-q', 'origin', 'master');
  const apps = [await times('papers'), await times('binventory')];
  console.log(JSON.stringify({ measuredAt: new Date(), source: 'Argo CD deployedAt', apps,
    slowerMedian: Math.max(...apps.map(a => a.median)) }, null, 2));
} finally {
  close();
}
