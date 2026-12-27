// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThingPicker } from '../../src/client/finder.js';
import { holderProblem, sourceProblem } from '../../src/shared/move.js';
import type { Thing } from '../../src/shared/types.js';

const thing = (code: string, name: string, more: Partial<Thing> = {}): Thing => ({
  code,
  name,
  type: code.startsWith('BIN') ? 'bin' : 'asset',
  elevation: '',
  tier: null,
  look: null,
  portable: true,
  sighting: 'seen',
  description: '',
  parent: null,
  path: [],
  state: 'stored',
  lastSeenAt: 1,
  lastCountedAt: null,
  contentCount: 0,
  countableCount: 0,
  holdsThings: code.startsWith('BIN'),
  product: null,
  serialNumber: '',
  identifiers: [],
  assetTag: '',
  barcode: '',
  purchaseDate: null,
  priceCents: null,
  currency: 'USD',
  seller: '',
  quantity: null,
  level: null,
  soldPriceCents: null,
  soldCurrency: 'USD',
  disposedOn: null,
  createdAt: 1,
  ...more,
});

const gear = thing('BIN-014', 'Winter gear', { path: [thing('BIN-001', 'House'), thing('BIN-004', 'Garage')] });
const tent = thing('ITM-0014', 'Tent');
const shelf = thing('BIN-003', 'Shelf', { portable: false });

let found: Thing[];
const onPick = vi.fn();
const onAdd = vi.fn();

beforeEach(() => {
  found = [];
  vi.stubGlobal('fetch', async () => Response.json(found));
  render(
    <ThingPicker
      label="Code or name to move"
      check={sourceProblem}
      onPick={onPick}
      additions={(text) => [{ label: `Add “${text}” as new`, run: () => onAdd(text) }]}
    />,
    document.body,
  );
});
afterEach(() => {
  render(null, document.body);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const field = () => document.querySelector<HTMLInputElement>('input[aria-label="Code or name to move"]')!;
const status = () => document.querySelector('[role="status"]')!.textContent;
const rows = () => [...document.querySelectorAll<HTMLButtonElement>('.matches .row')];
const type = (text: string) => {
  field().value = text;
  field().dispatchEvent(new Event('input', { bubbles: true }));
};
const settled = () => new Promise((resolve) => setTimeout(resolve, 30));
const pressEnter = async () => {
  await settled();
  field().form!.requestSubmit();
  await settled();
};
const press = (key: string) =>
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

describe('pressing Enter', () => {
  it('never chooses for you, even with one match', async () => {
    found = [gear];
    type('14');
    for (let time = 0; time < 3; time++) await pressEnter();
    expect(onPick).not.toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
    expect(field().value).toBe('14');
    expect(status()).toBe('Only one thing matches “14”. Choose it if it is the right one.');

    rows()[0]!.click();
    await settled();
    expect(onPick).toHaveBeenCalledExactlyOnceWith(gear, 'list');
    expect(field().value).toBe('');
  });

  it('leaves alone what is typed while a code is looked up', async () => {
    let answer = (_: Response) => {};
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (answer = resolve)));
    type('BIN-014');
    await pressEnter();
    type('BIN-0');
    answer(Response.json([gear]));
    await settled();
    expect(onPick).toHaveBeenCalledExactlyOnceWith(gear, 'code');
    expect(field().value).toBe('BIN-0');
  });

  it.each(['leaving', 'pausing'])('does not act on a late lookup after %s the picker', async (action) => {
    let reply!: (response: Response) => void;
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (reply = resolve)));
    type('BIN-014');
    await pressEnter();
    render(action === 'leaving' ? null : <ThingPicker label="Code or name to move" paused onPick={onPick} />, document.body);
    reply(Response.json([gear]));
    await settled();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('goes straight through with a complete code', async () => {
    found = [gear];
    type('bin-014');
    await pressEnter();
    expect(onPick).toHaveBeenCalledExactlyOnceWith(gear, 'code');
  });

  it('gives a typed product number the same form as a scanned one', async () => {
    const food = thing('ITM-0018', 'Cat food', { barcode: '036000291452' });
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (path: string) => {
      asked.push(new URL(path, 'http://localhost').searchParams.get('q')!);
      return Response.json([food]);
    });
    type('0036000291452');
    await pressEnter();
    expect(onPick).toHaveBeenCalledExactlyOnceWith(food, 'code');
    expect(new Set(asked)).toEqual(new Set(['036000291452']));
  });

  it('keeps the text and adds nothing when there is no match', async () => {
    type('BIN-999');
    await pressEnter();
    expect(status()).toBe('Nothing matches “BIN-999”.');
    expect(field().value).toBe('BIN-999');
    expect(onPick).not.toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
  });
});

describe('an asset that nothing goes into', () => {
  const server = thing('ITM-0007', 'Server');
  const asked: [string, unknown][] = [];

  beforeEach(() => {
    asked.length = 0;
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      if (init.method !== 'PATCH') return Response.json([server]);
      asked.push([path, JSON.parse(init.body as string)]);
      return Response.json({ ...server, holdsThings: true });
    });
    render(null, document.body);
    render(<ThingPicker label="Code or name to move" check={holderProblem} onPick={onPick} />, document.body);
  });

  it('is not chosen by its code, and one tap allows and chooses it', async () => {
    type('ITM-0007');
    await pressEnter();
    expect(onPick).not.toHaveBeenCalled();
    const [row] = rows();
    expect(row!.getAttribute('aria-disabled')).toBe('true');
    expect(row!.textContent).toContain('Nothing goes into Server unless you allow it.');
    expect(status()).toBe('1 match.');
    row!.click();
    await settled();
    expect(asked).toEqual([]);

    document.querySelector<HTMLButtonElement>('button[aria-label="Allow it for Server"]')!.click();
    await settled();
    expect(asked).toEqual([['/api/things/ITM-0007', { holdsThings: true }]]);
    expect(onPick).toHaveBeenCalledExactlyOnceWith({ ...server, holdsThings: true }, 'list');
  });

  it('stays in the list when allowing it fails', async () => {
    type('ITM-0007');
    await pressEnter();
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) =>
      init.method === 'PATCH' ? Response.json({ error: 'Not now' }, { status: 503 }) : Response.json([server]),
    );
    document.querySelector<HTMLButtonElement>('button[aria-label="Allow it for Server"]')!.click();
    await settled();
    expect(document.querySelector('[role="alert"]')!.textContent).toBe('Not now');
    expect(field().value).toBe('ITM-0007');
    expect(rows()).toHaveLength(1);
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe('the list', () => {
  it('stops offering the previous matches while looking up new text', async () => {
    found = [gear];
    type('14');
    await pressEnter();
    expect(rows()[0]!.textContent).toContain(gear.name);
    type('tent');
    await settled();
    expect(rows()).toHaveLength(0);
    expect(status()).toBe('');
  });

  it('is reached with the arrow keys', async () => {
    found = [gear, tent];
    type('14');
    await pressEnter();
    field().focus();
    press('ArrowDown');
    press('ArrowDown');
    expect(document.activeElement).toBe(rows()[1]);
    press('ArrowUp');
    expect(document.activeElement).toBe(rows()[0]);
    press('ArrowUp');
    expect(document.activeElement).toBe(field());
  });

  it('names each match in full for a screen reader', async () => {
    found = [gear];
    type('14');
    await pressEnter();
    expect(rows()[0]!.getAttribute('aria-label')).toBe('Winter gear, BIN-014, Bin, portable, in House, Garage');
  });

  it('shows what cannot be chosen, says why, and refuses it', async () => {
    found = [shelf];
    for (const text of ['3', 'BIN-003']) {
      type(text);
      await pressEnter();
      const [row] = rows();
      expect(row!.getAttribute('aria-disabled')).toBe('true');
      expect(row!.textContent).toContain('Shelf is stationary.');
      row!.click();
      await settled();
      expect(onPick).not.toHaveBeenCalled();
      expect(status()).toBe(`Nothing that matches “${text}” can be chosen here.`);
    }
  });

  it('says when there are more matches than it shows', async () => {
    found = Array.from({ length: 11 }, (_, index) => thing(`BIN-1${10 + index}`, `Tote ${index}`));
    type('tote');
    await pressEnter();
    expect(status()).toBe('11 things match “tote”. Choose one. Showing the closest 8.');
    rows()
      .find((row) => row.textContent === 'Show 3 more')!
      .click();
    await settled();
    expect(status()).toBe('11 things match “tote”. Choose one.');
  });
});
