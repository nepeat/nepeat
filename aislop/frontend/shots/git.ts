import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** Where this branch left master, as GitHub has it, because the one here can be days old. */
export function parting(): string {
  const url = 'https://github.com/nepeat/nepeat.git';
  try {
    const master = git('ls-remote', url, 'refs/heads/master').split(/\s/)[0]!;
    git('fetch', '--quiet', '--no-write-fetch-head', url, master);
    return git('merge-base', 'HEAD', master);
  } catch {
    return 'HEAD';
  }
}

/** The files of the app that this branch or the working tree changes. Deleted ones are left out. */
export const changedSince = (base: string) =>
  [...new Set([...git('diff', '--name-only', '--relative', '--diff-filter=d', base).split('\n'), ...git('ls-files', '--others', '--exclude-standard').split('\n')])].filter(Boolean);

const workspace = ['aislop/frontend', 'aislop/pnpm-lock.yaml', 'aislop/package.json', 'aislop/pnpm-workspace.yaml'];

export function changedPages(base: string) {
  const top = git('rev-parse', '--show-toplevel');
  const app = git('rev-parse', '--show-prefix');
  const paths = ['--', app, ...workspace];
  const tracked = git('-C', top, 'diff', '--name-only', '-z', base, ...paths);
  const added = git('-C', top, 'ls-files', '--others', '--exclude-standard', '-z', ...paths);
  return (tracked + added).split('\0').filter(Boolean).map(file => file.startsWith(app) ? file.slice(app.length) : file);
}

export function siteOf(base: string, build: (cwd: string, output: string) => void) {
  const top = git('rev-parse', '--show-toplevel');
  const app = git('rev-parse', '--show-prefix').replace(/\/$/, '');
  const tree = git('-C', top, 'ls-tree', base, '--', app, ...workspace);
  const key = createHash('sha256').update(tree).digest('hex');
  const cache = join(process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'aislop-sites');
  const site = join(cache, key);
  if (existsSync(site)) return site;
  mkdirSync(cache, { recursive: true });
  const checkout = mkdtempSync(join(cache, 'checkout-'));
  const output = mkdtempSync(join(cache, 'build-'));
  try {
    const archive = join(checkout, 'source.tar');
    const paths = tree.split('\n').map(line => line.split('\t')[1]!);
    execFileSync('git', ['-C', top, 'archive', '--output', archive, base, '--', ...paths]);
    execFileSync('tar', ['-xf', archive, '-C', checkout]);
    const cwd = join(checkout, app);
    execFileSync('pnpm', ['install', '--ignore-scripts', '--frozen-lockfile', '--prefer-offline'], { cwd, stdio: 'inherit' });
    build(cwd, output);
    try {
      renameSync(output, site);
    } catch (error) {
      if (!existsSync(site)) throw error;
    }
  } finally {
    rmSync(output, { recursive: true, force: true });
    rmSync(checkout, { recursive: true, force: true });
  }
  return site;
}
