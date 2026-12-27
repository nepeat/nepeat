import { readFileSync } from 'node:fs';

export type DaemonApi = <T>(path: string, body: unknown) => Promise<T>;

export function connect(appUrl: string, keyFile: string): DaemonApi {
  const url = new URL(appUrl);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) {
    throw new Error('Use the HTTPS address of binventory');
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Use the site origin');
  const key = readFileSync(keyFile, 'utf8').trim();
  if (!/^bpd_[\w-]{43}$/.test(key)) throw new Error('Check the print daemon key file');
  return async <T>(path: string, body: unknown): Promise<T> => {
    if (!/^[a-z0-9/-]+$/.test(path)) throw new Error('Invalid daemon endpoint');
    const response = await fetch(`${url.origin}/api/daemon/${path}`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`The app returned ${response.status}`);
    return response.json() as Promise<T>;
  };
}
