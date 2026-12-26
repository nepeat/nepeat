import { describe, expect, it } from 'vitest';
import { isBrowsing, isListOnly, keepList, longAddress, placeAddress, placeAt, viewOf } from '../src/shared/addresses.js';

const at = (path: string) => new URL(path, 'https://binventory.example.com');
const view = (path: string) => viewOf(at(path));

describe('what a wide screen shows for an address', () => {
  it('opens the address on a label next to the place it belongs to', () => {
    expect(view('/BIN-014')).toEqual({ name: 'place', place: 'BIN-014', opened: 'BIN-014' });
    expect(view('/bin-14')).toEqual({ name: 'place', place: 'BIN-014', opened: 'BIN-014' });
    expect(view('/ITM-0007')).toEqual({ name: 'place', place: null, opened: 'ITM-0007' });
  });

  it('keeps the list that a thing was opened from', () => {
    expect(view('/ITM-0007?list=low')).toEqual({ name: 'list', list: 'low', opened: 'ITM-0007' });
    expect(view('/ITM-0007?list=history')).toEqual({ name: 'list', list: 'history', opened: 'ITM-0007' });
    expect(view('/ITM-0007?q=usb%20c')).toEqual({ name: 'search', query: 'usb c', opened: 'ITM-0007' });
    expect(view('/BIN-020?in=BIN-014')).toEqual({ name: 'place', place: 'BIN-014', opened: 'BIN-020' });
    expect(view('/ITM-0007/edit?list=low')).toEqual({ name: 'list', list: 'low', opened: 'ITM-0007' });
  });

  it('ignores a list or place that does not exist', () => {
    expect(view('/ITM-0007?list=nonsense&in=nonsense')).toEqual({ name: 'place', place: null, opened: 'ITM-0007' });
    expect(view('/list/nonsense')).toEqual({ name: 'page' });
  });

  it('knows the addresses that are only a list', () => {
    for (const path of ['/', '/?q=usb', '/places', '/list/low', '/history', '/count']) {
      expect(isListOnly(view(path)), path).toBe(true);
    }
    for (const path of ['/BIN-014', '/count/BIN-014', '/stow', '/move', '/new', '/labels', '/account', '/nonsense']) {
      expect(isListOnly(view(path)), path).toBe(false);
    }
  });

  it('opens an asset that holds things with its own contents', () => {
    expect(view(placeAddress('ITM-0001'))).toEqual({ name: 'place', place: 'ITM-0001', opened: 'ITM-0001' });
    expect(placeAddress('BIN-014')).toBe('/BIN-014');
  });
});

it('starts something new in the place that is open', () => {
  const place = (path: string) => placeAt(at(path));
  for (const path of ['/BIN-014', '/BIN-014?list=low', '/BIN-014?in=BIN-002', '/BIN-014/edit', '/count/BIN-014', '/stow/BIN-014', '/ITM-0007?in=BIN-014']) {
    expect([path, place(path)]).toEqual([path, 'BIN-014']);
  }
  for (const path of ['/', '/places', '/ITM-0007', '/ITM-0007?list=low', '/count', '/stow', '/orders/1', '/new?in=BIN-014']) {
    expect([path, place(path)]).toEqual([path, null]);
  }
});

describe('a scan', () => {
  it('goes to the search only where the page has no use for it', () => {
    for (const path of ['/', '/places', '/list/low', '/BIN-014', '/ITM-0007?list=low']) {
      expect(isBrowsing(at(path)), path).toBe(true);
    }
    for (const path of ['/new', '/ITM-0007/edit', '/move', '/stow/BIN-014', '/count', '/count/BIN-014', '/labels']) {
      expect(isBrowsing(at(path)), path).toBe(false);
    }
  });
});

describe('editing a thing that was opened from a list', () => {
  it('keeps the list on the way there and back', () => {
    expect(keepList(at('/ITM-0007?list=low'), '/ITM-0007/edit')).toBe('/ITM-0007/edit?list=low');
    expect(keepList(at('/ITM-0007/edit?list=low'), '/ITM-0007')).toBe('/ITM-0007?list=low');
  });

  it('changes nothing else', () => {
    expect(keepList(at('/BIN-020?in=BIN-014'), '/BIN-020')).toBe('/BIN-020');
    expect(keepList(at('/ITM-0007?list=low'), '/ITM-0008/edit')).toBe('/ITM-0008/edit');
    expect(keepList(at('/ITM-0007?list=low'), '/move?from=ITM-0007')).toBe('/move?from=ITM-0007');
    expect(keepList(at('/ITM-0007'), '/ITM-0007/edit')).toBe('/ITM-0007/edit');
  });
});

it('writes a short code in an address in full, and leaves other addresses alone', () => {
  const long = (path: string) => longAddress(at(path));
  expect([long('/i1'), long('/I1'), long('/B1234/')]).toEqual(['/ITM-0001', '/ITM-0001', '/BIN-1234']);
  expect(long('/i7/edit?list=low')).toBe('/ITM-0007/edit?list=low');
  expect(['/', '/ITM-0001', '/bin-14', '/i', '/i1x', '/list/b1', '/?q=i1'].map(long)).toEqual(Array(7).fill(null));
});
