// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { api, Conflict, NoConnection } from '../../src/client/api.js';
import { describeEvent, describeType } from '../../src/client/format.js';
import { LotStock } from '../../src/client/lot-stock.js';
import { ThingList } from '../../src/client/ui.js';
import { lotLabel, totalOf, type Lot } from '../../src/shared/lots.js';
import type { Thing } from '../../src/shared/types.js';

const gone: Lot = { number: 'A', date: '2019-01', kind: 'expires', quantity: 0 };
const first: Lot = { number: 'B', date: '2020-06', kind: 'best_by', quantity: 2 };
const next: Lot = { number: 'C', date: '2020-07-03', kind: 'use_by', quantity: 3 };
const item = (lots: Lot[]) => ({
  id: 'k7f3qx'.padEnd(26, 'z'), code: 'itm-k7f3qx', name: 'Crackers', type: 'consumable', food: true,
  lots, quantity: totalOf(lots), path: [] as Thing['path'], state: 'stored', sighting: 'seen', tier: null,
}) as Thing;

afterEach(async () => {
  await act(() => render(null, document.body));
  vi.restoreAllMocks();
});

const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent === name)!;
const press = (name: string) => act(async () => button(name).click());
const choose = (lot: Lot) => act(() => {
  const label = [...document.querySelectorAll('dialog label')].find((each) => each.textContent.includes(lotLabel(lot)))!;
  label.querySelector('input')!.click();
});
const amount = (value: string) => act(() => {
  const field = document.querySelector<HTMLInputElement>('.stepper input')!;
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
});
const showList = (lots: Lot[]) => act(() => render(<ThingList things={[item(lots)]} canTake />, document.body));
const closed = () => expect.poll(() => document.querySelector('dialog')).toBeNull();

it('takes from the first nonempty lot by default and retries that exact change even if the list refreshed', async () => {
  const save = vi.spyOn(api, 'changeLot').mockRejectedValueOnce(new NoConnection('No connection')).mockResolvedValue(item([next]));
  await showList([gone, first, next]);
  await press('Take');
  const dialog = document.querySelector('dialog')!;
  expect(dialog.textContent).not.toContain(lotLabel(gone));
  expect(dialog.textContent).toContain('Past best-by date');
  await amount('3');
  expect(dialog.querySelector<HTMLButtonElement>('.primary')!.disabled).toBe(true);
  await amount('2');
  await press('Take 2');
  expect(save).toHaveBeenCalledExactlyOnceWith(item([]).id, { action: 'take', lot: first, amount: 2 }, expect.any(String));
  await expect.poll(() => button('Try again')).toBeTruthy();
  expect(dialog.textContent).not.toContain('open it again');
  await showList([next]);
  await press('Try again');
  await closed();
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
});

it('explains how to get the current stock after a stale count is refused', async () => {
  vi.spyOn(api, 'changeLot').mockRejectedValue(new Conflict('The lot has changed.'));
  await showList([first]);
  await press('Take');
  await press('Take 1');
  await expect.poll(() => button('Review latest')).toBeTruthy();
  expect(document.querySelector('dialog')!.textContent).toContain('The lot has changed.');
  expect(button('Try again')).toBeUndefined();
  await showList([{ ...first, quantity: 1 }]);
  await press('Cancel');
  await press('Take');
  expect(document.querySelector('dialog')!.textContent).toContain('1 left');
});

it('allows choosing a different lot without taking from the earlier one', async () => {
  const save = vi.spyOn(api, 'changeLot').mockResolvedValue(item([first]));
  await showList([first, next]);
  await press('Take');
  await choose(next);
  expect(document.querySelector('dialog')!.textContent).toContain('Past use-by date');
  await press('Take 1');
  await closed();
  expect(save.mock.calls[0]?.[1]).toEqual({ action: 'take', lot: next, amount: 1 });
});

it('allows stowing an undated lot when empty, or adding to a specific lot, even one at zero', async () => {
  vi.spyOn(api, 'photoService').mockResolvedValue({ host: null });
  const save = vi.spyOn(api, 'changeLot').mockResolvedValue(item([first]));
  await showList([]);
  expect(button('Take').disabled).toBe(true);
  await press('Stow');
  await press('Stow 1');
  await closed();
  expect(save.mock.calls[0]?.[1]).toMatchObject({ action: 'stow', lot: { number: '', date: '', quantity: 0 }, amount: 1 });
  await showList([gone, first]);
  await press('Stow');
  await choose(gone);
  expect(document.querySelector('dialog')!.textContent).toContain('Expired');
  await press('Stow 1');
  await closed();
  expect(save.mock.calls[1]?.[1]).toEqual({ action: 'stow', lot: gone, amount: 1 });
  expect(save.mock.calls[1]?.[2]).not.toBe(save.mock.calls[0]?.[2]);
});

it('counts just one lot down to zero and offers to discard all or part', async () => {
  const save = vi.spyOn(api, 'changeLot').mockResolvedValue(item([]));
  await act(() => render(<LotStock thing={item([first, next])} />, document.body));
  await press('Count');
  await amount('0');
  await press('Save count');
  await closed();
  expect(save.mock.calls[0]?.[1]).toEqual({ action: 'count', lot: first, amount: 0 });
  await press('Discard');
  expect(button('Discard 2').disabled).toBe(false);
  await amount('0');
  expect(document.querySelector<HTMLButtonElement>('dialog .danger')!.disabled).toBe(true);
  await amount('1');
  await press('Discard 1');
  await closed();
  expect(save.mock.calls[1]?.[1]).toEqual({ action: 'discard', lot: first, amount: 1 });
});

it('distinguishes the quantity changed from the new total in history', () => {
  expect(describeType(item([]))).toBe('Food');
  const from = { id: 'm4xw9a'.padEnd(26, 'z'), code: 'loc-m4xw9a', name: 'Elsewhere' };
  const event = { id: 1, at: 1, actor: 'Test', thing: item([]), from, to: null };
  const place = 'Pantry › Rack A › Level 2';
  const actions = [['picked', 'Took'], ['restocked', 'Added'], ['counted', 'Counted'], ['discarded', 'Discarded'], ['restored', 'Restored']] as const;
  for (const [type, verb] of actions) {
    const text = describeEvent({ ...event, type, detail: { lot: first, left: 5, place } });
    expect(text).toContain(`${verb} 2`);
    expect(text).toContain(lotLabel(first));
    expect(text).toContain('5 left');
    expect(text).not.toContain(from.name);
    if (type === 'discarded' || type === 'restored') expect(text).toContain(place);
  }
  const count = describeEvent({ ...event, type: 'counted', detail: { lots: [first, next], left: 5 } });
  expect(count).toContain(`2 × ${lotLabel(first)}`);
  expect(count).toContain(`3 × ${lotLabel(next)}`);
  for (const [type, verb] of [['restocked', 'Added'], ['picked', 'Took']] as const) {
    expect(describeEvent({ ...event, type, detail: { lots: [first, next], left: 9 } })).toContain(`${verb} 5 in all; 2 × ${lotLabel(first)}; 3 × ${lotLabel(next)}`);
  }
});
