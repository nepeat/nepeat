import { afterEach, expect, test, vi } from 'vitest';
import { api, Gone, Refused, transport } from '../src/client/api.js';

const original = transport.request;
afterEach(() => {
  transport.request = original;
  vi.restoreAllMocks();
});
const answer = (response: () => Response) => { transport.request = async () => response(); };

test('a request that is never answered ends with an error', async () => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const asked = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(5));
  transport.request = (_, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
  await expect(api.catalog()).rejects.toThrow('No connection');
  expect(asked.mock.calls[0]![0]).toBeLessThanOrEqual(30_000);
});

test('an error says whether the server refused or may have done it', async () => {
  answer(() => Response.json({ error: 'This paper has changed' }, { status: 409 }));
  await expect(api.undo('a')).rejects.toThrow(Refused);
  answer(() => Response.json({ error: 'Not found' }, { status: 404 }));
  await expect(api.detail('a')).rejects.toThrow(Gone);
  answer(() => new Response('', { status: 502 }));
  await expect(api.undo('a')).rejects.not.toThrow(Refused);
  answer(() => new Response('<!doctype html>'));
  await expect(api.catalog()).rejects.toThrow('Unexpected answer');
});
