// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DateFlag } from '../../src/client/pages/home.js';
import { BinDrawing } from '../../src/client/slots.js';
import { Badges, ThingList } from '../../src/client/ui.js';
import type { Lot } from '../../src/shared/lots.js';
import type { Thing } from '../../src/shared/types.js';

const lot: Lot = { number: 'Q1', kind: 'best_by', date: '2028-04', quantity: 3 };
const thing = (code: string, name: string, extra: Partial<Thing>) =>
  ({ code, name, id: code.slice(4).padEnd(26, 'z'), state: 'stored', sighting: 'seen', path: [], ...extra }) as Thing;
const food = thing('itm-qcry26', 'Crackers', { type: 'consumable', food: true, quantity: 3, lots: [lot], firstDate: lot });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2028, 4, 1, 0, 5));
});

afterEach(() => {
  render(null, document.body);
  vi.useRealTimers();
});

it('identifies food and keeps the wording and precision of a past best-by date in a list', () => {
  render(<ThingList things={[food]} />, document.body);
  expect(document.querySelector('.icon title')?.textContent).toBe('Food');
  expect(document.querySelector('.row-kind')?.textContent).toBe('Food');
  expect(document.querySelector('.date-badge.badge-bad')?.textContent).toBe('Past best-by: Apr 2028');
});

it('warns about today and the next two weeks, not later, empty or undated lots', () => {
  const warning = (date: string, quantity = 1) => {
    render(<Badges thing={{ ...food, firstDate: { ...lot, kind: 'expires', date, quantity } }} />, document.body);
    return document.querySelector('.date-badge')?.textContent;
  };
  expect(warning('2028-05-01')).toBe('Expires May 1, 2028 (soon)');
  expect(warning('2028-05-15')).toBe('Expires May 15, 2028 (soon)');
  expect(warning('2028-05-16')).toBeUndefined();
  expect(warning('2028-04-30', 0)).toBeUndefined();
  expect(warning('')).toBeUndefined();
});

it('marks a slot even if the first thing shown is not the one with a date', () => {
  const bin = thing('bin-qcry36', 'Caddy', { type: 'bin', split: { axis: 'across', cuts: [3] } });
  const slot = thing('bin-qcry46', 'Left', {
    type: 'bin', slot: 'Left', contentCount: 2, firstDate: lot, directDates: [{ code: food.code, date: lot.date }],
  });
  const spoon = thing('itm-qcry56', 'Spoon', { type: 'asset', parent: slot.id });
  render(<BinDrawing bin={bin} contents={[slot]} inside={[spoon, { ...food, parent: slot.id }]} />, document.body);
  const link = document.querySelector('.bin-slot')!;
  expect(link.textContent).toContain('Spoon');
  expect(link.getAttribute('aria-label')).not.toContain('Apr 2028');
  const mark = document.querySelector('.bin-plan .date-mark')!;
  expect(mark.getAttribute('aria-label')).toBe('1 past date in Left');
  expect(mark.getAttribute('href')).toBe(`/${food.code}`);
  expect(document.querySelector('.slot-contents h2 .date-hint')?.textContent).toBe('1 past date');
  expect(document.querySelectorAll('.date-badge')).toHaveLength(1);
  expect(document.querySelector('.row .date-badge')?.textContent).toBe('Past best-by: Apr 2028');
});

it('keeps date kinds distinct and separates an item link from the place picker', () => {
  for (const [kind, text] of [['best_by', 'Past best-by:'], ['use_by', 'Past use-by:'], ['expires', 'Expired']] as const) {
    const item = { ...food, firstDate: { ...lot, kind } };
    const place = thing('bin-qcry36', 'Caddy', { type: 'bin', firstDate: lot, directDates: [
      { code: item.code, date: lot.date }, { code: item.code, date: '2028-05-15' }, { code: 'itm-qcry37', date: '2028-09' },
    ] });
    render(<ThingList things={[place, item]} onChoose={() => {}} />, document.body);
    const [choose, pick] = document.querySelectorAll('button.row');
    expect(choose!.getAttribute('aria-label')).not.toContain('Apr 2028');
    expect(choose!.querySelector('a')).toBeNull();
    expect(pick!.getAttribute('aria-label')).toContain(`${text} Apr 2028`);
    expect(document.querySelector('.date-hint')?.getAttribute('href')).toBe(`/${food.code}`);
    expect(document.querySelector('.date-hint')?.textContent).toBe('1 past date · 1 soon');
  }
});

it('links both counts to the dates page only when a lot needs attention', () => {
  for (const dates of [undefined, { past: 0, soon: 0 }]) {
    render(<DateFlag dates={dates} />, document.body);
    expect(document.querySelector('a')).toBeNull();
  }
  for (const dates of [{ past: 0, soon: 1 }, { past: 3, soon: 0 }, { past: 2, soon: 4 }]) {
    render(<DateFlag dates={dates} />, document.body);
    const flag = document.querySelector('a[href="/list/dates"]')!;
    expect(flag.textContent).toContain(`${dates.past} past`);
    expect(flag.textContent).toContain(`${dates.soon} soon`);
  }
});
