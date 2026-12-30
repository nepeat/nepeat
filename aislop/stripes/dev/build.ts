/** Names the commit in the build. Vite hands variables that start with VITE_ to the page. */
import { execFileSync } from 'node:child_process';

try {
  process.env.VITE_BUILD ??= execFileSync('git', ['describe', '--always', '--dirty'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
} catch { /* Built outside a repository. */ }
