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

test('a covered page has as long as the server takes to draw it', async () => {
  const asked = vi.spyOn(AbortSignal, 'timeout');
  let signal: AbortSignal | null | undefined;
  transport.request = async (_, init) => {
    signal = init?.signal;
    return Response.json({ image: '', lines: [] });
  };
  await api.layout('1/pages/1/layout?size=thumb');
  const times = asked.mock.calls.map(([time]) => time);
  expect(signal).toBe(asked.mock.results[times.indexOf(120_000)]!.value);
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

test('oversize PDFs and photo batches are refused before a request is sent', async () => {
  const sent = vi.fn();
  transport.request = sent;
  const photo = (size: number) => ({ size, name: 'photo.jpg' }) as File;
  await expect(api.upload([photo(95_000_000)])).rejects.toThrow('95 MB');
  await expect(api.upload([photo(48_000_000), photo(47_000_000)])).rejects.toThrow('95 MB');
  expect(sent).not.toHaveBeenCalled();
});

test('a reduced page travels with the untouched photo it came from', async () => {
  const reduced = new File(['small'], 'front.jpg');
  const photo = new File(['taken'], 'front.png');
  const back = new File(['next'], 'back.jpg');
  transport.request = async (_, init) => {
    const body = init!.body as FormData;
    expect([...body.keys()]).toEqual(['file', 'original', 'file']);
    expect(await (body.get('original') as File).text()).toBe('taken');
    return Response.json({ job: '1' });
  };
  await api.upload([reduced, back], [], [photo, back]);
});
