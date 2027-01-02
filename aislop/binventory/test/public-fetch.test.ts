import { execFileSync } from 'node:child_process';
import type { LookupAddress } from 'node:dns';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { isPublic, publicFetch } from '../src/server/public-fetch.js';

let server: Server;
let ca: string;
let port: number;
const asked = vi.fn();
const directory = mkdtempSync(join(tmpdir(), 'binventory-fetch-'));

beforeAll(async () => {
  const [key, cert] = [join(directory, 'key.pem'), join(directory, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=auth.example.org',
    '-addext', 'subjectAltName=DNS:auth.example.org'], { stdio: 'ignore' });
  ca = readFileSync(cert, 'utf8');
  server = createServer({ key: readFileSync(key), cert: ca }, (request, response) => {
    asked(request.url);
    if (request.url === '/away') return response.writeHead(302, { location: '/' }).end();
    if (request.url === '/long') return response.end('x'.repeat(300 * 1024));
    if (request.url === '/slow') return;
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"fine":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  ({ port } = server.address() as AddressInfo);
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  rmSync(directory, { recursive: true });
});

/** A name that leads to `addresses`. */
const at = (addresses: LookupAddress[], allowed: string[] = []) => publicFetch(allowed, {
  ca, resolve: ((_: string, __: object, tell: (error: null, found: LookupAddress[]) => void) => tell(null, addresses)) as never,
});
const call = (fetch: ReturnType<typeof publicFetch>, address: string, signal?: AbortSignal) =>
  fetch(address, { method: 'GET', headers: {}, body: undefined, redirect: 'manual', ...(signal && { signal }) });
const here = [{ address: '127.0.0.1', family: 4 }];

it.each([
  '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
  '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', 'ff02::1', '::ffff:10.0.0.1', '::ffff:93.184.215.14', '64:ff9b::a00:1', '2002:a00:1::1', '2001:db8::1', 'name.example.org',
])('does not take %s as a public address', (address) => expect(isPublic(address)).toBe(false));
it.each(['93.184.215.14', '1.1.1.1', '2606:4700::6810:1'])('takes %s as a public address', (address) => expect(isPublic(address)).toBe(true));

it('asks nothing of a name that leads inside, even when only one of its addresses does', async () => {
  for (const addresses of [here, [{ address: '93.184.215.14', family: 4 }, ...here], [{ address: '::1', family: 6 }]]) {
    await expect(call(at(addresses), 'https://auth.example.org/')).rejects.toThrow('fetch failed');
  }
  for (const address of ['https://127.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://0x7f.1/', 'http://auth.example.org/', 'https://auth.example.org:8443/', 'https://a:b@auth.example.org/']) {
    await expect(call(at(here), address)).rejects.toThrow('fetch failed');
  }
  expect(asked).not.toHaveBeenCalled();
});

it('reaches a host inside that the operator has named, follows nothing and reads only so much', async () => {
  const host = `auth.example.org:${port}`;
  const fetch = at(here, [host]);
  expect(await (await call(fetch, `https://${host}/`)).json()).toEqual({ fine: true });
  const away = await call(fetch, `https://${host}/away`);
  expect(away.status).toBe(302);
  expect(asked).toHaveBeenCalledTimes(2);
  await expect(call(fetch, `https://${host}/long`)).rejects.toThrow('fetch failed');
  await expect(call(fetch, `https://${host}/slow`, AbortSignal.timeout(100))).rejects.toThrow(/timeout/i);
});
