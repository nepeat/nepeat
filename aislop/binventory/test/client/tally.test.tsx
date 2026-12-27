// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ThingList } from '../../src/client/ui.js';
import type { Thing } from '../../src/shared/types.js';

type Answer = { left: number; at: number } | 'lost' | 'refused';

let list: HTMLElement;
let sent: { path: string; body: unknown; key: string }[];
/** Answers the oldest request that waits. */
let answer: (with_: Answer) => Promise<void>;
let number = 0;
let thing: Thing;

beforeEach(async () => {
  vi.useFakeTimers();
  number++;
  thing = {
    id: `straps-${number}`,
    code: `itm-${number}`,
    type: 'consumable',
    name: 'Straps',
    tier: null,
    elevation: '',
    portable: true,
    sighting: 'seen',
    state: 'stored',
    contentCount: 0,
    path: [] as Thing['path'],
    quantity: 8,
    level: null,
    lastSeenAt: 100,
  } as Thing;
  sent = [];
  const waiting: { resolve: (response: Response) => void; reject: (failure: Error) => void }[] = [];
  vi.stubGlobal('fetch', (path: string, { body, headers }: { body: string; headers: Record<string, string> }) => {
    sent.push({ path, body: JSON.parse(body), key: headers['idempotency-key']! });
    return new Promise<Response>((resolve, reject) => waiting.push({ resolve, reject }));
  });
  answer = (it) =>
    act(async () => {
      const request = waiting.shift()!;
      if (it === 'lost') request.reject(new TypeError('Load failed'));
      else if (it === 'refused') request.resolve(Response.json({ error: 'Straps is already gone' }, { status: 409 }));
      else request.resolve(Response.json({ ...thing, quantity: it.left, lastSeenAt: it.at }));
      await vi.advanceTimersByTimeAsync(0);
    });
  list = document.body.appendChild(document.createElement('div'));
  await show();
});
afterEach(async () => {
  await act(() => render(null, list));
  list.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const show = (more: Partial<Thing> = {}) => act(() => render(<ThingList things={[{ ...thing, ...more }]} canTake />, list));
const badge = () => list.querySelector('.badge')!.textContent;
const buttons = () => [...list.querySelectorAll('button')];
const press = (label: string) => act(() => buttons().find(({ textContent }) => textContent === label)!.click());
const wait = (time: number) => act(async () => void (await vi.advanceTimersByTimeAsync(time)));

it('counts taps at once and saves those in a row as one difference', async () => {
  for (const left of ['7 left', '6 left', '5 left']) {
    await press('Take');
    expect(badge()).toBe(left);
    await wait(1000);
  }
  expect(sent).toEqual([]);
  await wait(500);
  expect(sent).toMatchObject([{ path: `/api/things/${thing.id}/pick`, body: { take: 3 } }]);
  await answer({ left: 5, at: 200 });
  expect(badge()).toBe('5 left');
  await press('Stow');
  await wait(1500);
  expect(sent[1]).toMatchObject({ path: `/api/things/${thing.id}/restock`, body: { add: 1 } });
  expect(sent[1]!.key).not.toBe(sent[0]!.key);
});

it('sends nothing for a slip that was put back in time', async () => {
  await press('Take');
  await press('Stow');
  await wait(5000);
  expect(badge()).toBe('8 left');
  expect(sent).toEqual([]);
});

it('shows what is really left once another device has taken some too', async () => {
  await press('Take');
  await wait(1500);
  await show({ quantity: 6, lastSeenAt: 150 });
  expect(badge()).toBe('7 left');
  await answer({ left: 5, at: 200 });
  expect(badge()).toBe('5 left');
  await show({ quantity: 3, lastSeenAt: 300 });
  expect(badge()).toBe('3 left');
});

it('counts taps during a save, and saves them after it', async () => {
  await press('Take');
  await wait(1500);
  await press('Take');
  await press('Take');
  expect(badge()).toBe('5 left');
  await wait(1500);
  expect(sent).toHaveLength(1);
  await answer({ left: 7, at: 200 });
  expect(badge()).toBe('5 left');
  expect(sent[1]!.body).toEqual({ take: 2 });
});

it('never shows a negative balance when another device used the last piece during a save', async () => {
  await show({ quantity: 2 });
  await press('Take');
  await wait(1500);
  await press('Take');
  await answer({ left: 0, at: 200 });
  expect(badge()).toBe('Out');
  expect(buttons()[0]!.disabled).toBe(true);
});

it('sends both keyed changes in order on page exit without waiting for the first reply', async () => {
  await show({ quantity: 0 });
  await press('Stow');
  await wait(1500);
  await press('Take');
  await act(() => render(null, list));
  await act(() => void dispatchEvent(new Event('pagehide')));
  expect(sent).toHaveLength(2);
  expect(sent[1]).toMatchObject({
    path: `/api/things/${thing.id}/stock`,
    body: [{ by: 1, key: sent[0]!.key }, { by: -1, key: expect.any(String) }],
  });
  await answer('lost');
  await answer({ left: 0, at: 200 });
  await show({ quantity: 0 });
  expect(badge()).toBe('Out');
  expect(list.querySelector('[role=alert]')).toBeNull();
  expect(sent).toHaveLength(2);
});

it('stops taking at zero, and goes on stowing', async () => {
  await show({ quantity: 1 });
  await press('Take');
  expect(badge()).toBe('Out');
  expect(buttons().map(({ disabled }) => disabled)).toEqual([true, false]);
  await press('Stow');
  expect(badge()).toBe('1 left');
});

it.each(['lost', 'refused'] as const)('goes back when the answer is %s, says why, and repeats the same request', async (problem) => {
  await press('Take');
  await press('Take');
  await wait(1500);
  await answer(problem);
  expect(badge()).toBe('8 left');
  expect(list.querySelector('[role=alert]')!.textContent).toMatch(problem === 'lost' ? /^Take 2: No connection/ : /^Take 2: Straps is already gone/);
  await wait(60_000);
  expect(sent).toHaveLength(1);

  await press('Try again');
  expect(sent[1]).toEqual(sent[0]);
  await answer({ left: 6, at: 200 });
  expect(badge()).toBe('6 left');
  expect(list.querySelector('[role=alert]')).toBeNull();
  expect(buttons().map(({ textContent }) => textContent)).toEqual(['Take', 'Stow']);
});

it('saves at once when the list goes away or the page is hidden', async () => {
  await press('Take');
  await act(() => void dispatchEvent(new Event('pagehide')));
  expect(sent).toHaveLength(1);
  await answer({ left: 7, at: 200 });
  await press('Take');
  await act(() => render(null, list));
  expect(sent).toHaveLength(2);
});

it('says for whom each button is, and what is left after a tap', async () => {
  expect(buttons().map((button) => button.getAttribute('aria-label'))).toEqual(['Take one Straps, 8 left', 'Stow one Straps, 8 left']);
  const status = list.querySelector('[role=status]')!;
  expect(status.textContent).toBe('');
  await press('Take');
  expect(status.textContent).toBe('7 left');
});

it('leaves everything else without buttons', async () => {
  for (const other of [{ type: 'asset' }, { type: 'bin' }, { type: 'location' }] as const) {
    await show({ ...other, quantity: null });
    expect(buttons()).toEqual([]);
  }
  await show({ quantity: null, level: 'low' });
  expect(buttons()).toEqual([]);
});
