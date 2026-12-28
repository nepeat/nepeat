import { execFileSync } from 'node:child_process';

export const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** Where this branch left master, as GitHub has it, because the one here can be days old. */
export function parting(): string {
  const url = 'https://github.com/nepeat/nepeat.git';
  let master = 'HEAD';
  try {
    master = git('ls-remote', url, 'refs/heads/master').split(/\s/)[0]!;
    git('fetch', '--quiet', '--no-write-fetch-head', url, master);
  } catch {}
  return git('merge-base', 'HEAD', master);
}

/** The files of the app that this branch or the working tree changes. Deleted ones are left out. */
export const changedSince = (base: string) =>
  [...new Set([...git('diff', '--name-only', '--relative', '--diff-filter=d', base).split('\n'), ...git('ls-files', '--others', '--exclude-standard').split('\n')])].filter(Boolean);
