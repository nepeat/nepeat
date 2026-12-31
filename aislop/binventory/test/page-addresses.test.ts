import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { currentAddress } from '../src/server/current-address.js';
import { openBrowser } from './browser.js';
import { EMAIL, SETTINGS, startApp, type TestApp } from './helpers.js';

let running: TestApp;

beforeEach(async () => {
  running = await startApp();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await running.close();
});

it.each(['/.//labels', '/items/..//labels', '/%2e//labels', '/.\\/labels'])(
  'returns home when the normalized address %s starts with two slashes',
  async (to) => {
    const { signIn } = await openBrowser(running);
    const landed = await signIn(EMAIL, `/auth/sign-in?${new URLSearchParams({ to })}`);
    expect(landed.headers.get('location')).toBe('/');
  },
);

it('updates old codes only on local page paths', async () => {
  const bin = await running.addOld('BIN-001', 'Film');
  const address = (path: string) => currentAddress(running.db, new URL(SETTINGS.publicUrl + path));
  expect(await address('/labels?in=BIN-001')).toBe(`/labels?in=${bin.code}`);
  expect(await address('//labels?in=BIN-001')).toBeNull();
});

it('checks readiness with a direct read of the inventory', async () => {
  const read = vi.spyOn(running.db, 'first');
  const transaction = vi.spyOn(running.db, 'transaction');
  expect((await running.open().request('/readyz')).status).toBe(200);
  expect(transaction).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledWith('SELECT id FROM things LIMIT 1');
});

it('asks for a year of HTTPS at every public HTTPS address except loopback', async () => {
  for (const [publicUrl, secure] of [
    ['https://inventory.owo.me', true], ['https://preview.example.org:8443', true], ['https://127.example.org', true],
    ['http://preview.example.org', false], ['http://localhost:8791', false], ['https://localhost:8791', false],
    ['https://test.localhost.', false], ['https://127.0.0.2', false], ['https://[::1]', false], ['https://[::ffff:127.0.0.1]', false],
  ] as const) {
    const app = running.open({ signIn: { ...SETTINGS, publicUrl } });
    const expected = secure ? 'max-age=31536000' : null;
    for (const path of ['/', '/healthz', '/api/session']) {
      const response = await app.request(publicUrl + path);
      expect(response.headers.get('strict-transport-security')).toBe(expected);
    }
  }
});
