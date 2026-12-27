import { describe, expect, it } from 'vitest';
import { isBrowsing, isListOnly, keepList, placeAddress, placeAt, viewOf } from '../src/shared/addresses.js';

const at = (path: string) => new URL(path, 'https://binventory.example.com');
const view = (path: string) => viewOf(at(path));

describe('what a wide screen shows for an address', () => {
  it('opens the address on a label next to the place it belongs to', () => {
    expect(view('/bin-k7f3qx')).toEqual({ name: 'place', place: 'bin-k7f3qx', opened: 'bin-k7f3qx' });
    expect(view('/BIN-K7F3QX')).toEqual({ name: 'place', place: 'bin-k7f3qx', opened: 'bin-k7f3qx' });
    expect(view('/loc-h2ge7r')).toEqual({ name: 'place', place: 'loc-h2ge7r', opened: 'loc-h2ge7r' });
    expect(view('/itm-t8bnc3')).toEqual({ name: 'place', place: null, opened: 'itm-t8bnc3' });
  });

  it('keeps the list that a thing was opened from', () => {
    expect(view('/itm-t8bnc3?list=low')).toEqual({ name: 'list', list: 'low', opened: 'itm-t8bnc3' });
    expect(view('/itm-t8bnc3?list=history')).toEqual({ name: 'list', list: 'history', opened: 'itm-t8bnc3' });
    expect(view('/itm-t8bnc3?q=usb%20c')).toEqual({ name: 'search', query: 'usb c', opened: 'itm-t8bnc3' });
    expect(view('/bin-m4xw9a?in=bin-k7f3qx')).toEqual({ name: 'place', place: 'bin-k7f3qx', opened: 'bin-m4xw9a' });
    expect(view('/itm-t8bnc3/edit?list=low')).toEqual({ name: 'list', list: 'low', opened: 'itm-t8bnc3' });
  });

  it('ignores a list or place that does not exist', () => {
    expect(view('/itm-t8bnc3?list=nonsense&in=nonsense')).toEqual({ name: 'place', place: null, opened: 'itm-t8bnc3' });
    expect(view('/list/nonsense')).toEqual({ name: 'page' });
  });

  it('knows the addresses that are only a list', () => {
    for (const path of ['/', '/?q=usb', '/places', '/list/low', '/history', '/count']) {
      expect(isListOnly(view(path)), path).toBe(true);
    }
    for (const path of ['/bin-k7f3qx', '/count/bin-k7f3qx', '/stow', '/move', '/new', '/labels', '/account', '/nonsense']) {
      expect(isListOnly(view(path)), path).toBe(false);
    }
  });

  it('opens an asset that holds things with its own contents', () => {
    expect(view(placeAddress('itm-w6pd4z'))).toEqual({ name: 'place', place: 'itm-w6pd4z', opened: 'itm-w6pd4z' });
    expect(placeAddress('bin-k7f3qx')).toBe('/bin-k7f3qx');
  });
});

it('starts something new in the place that is open', () => {
  const place = (path: string) => placeAt(at(path));
  for (const path of ['/bin-k7f3qx', '/bin-k7f3qx?list=low', '/bin-k7f3qx?in=loc-h2ge7r', '/bin-k7f3qx/edit', '/count/bin-k7f3qx', '/stow/bin-k7f3qx', '/itm-t8bnc3?in=bin-k7f3qx']) {
    expect([path, place(path)]).toEqual([path, 'bin-k7f3qx']);
  }
  for (const path of ['/', '/places', '/itm-t8bnc3', '/itm-t8bnc3?list=low', '/count', '/stow', '/orders/1', '/new?in=bin-k7f3qx']) {
    expect([path, place(path)]).toEqual([path, null]);
  }
});

describe('a scan', () => {
  it('goes to the search only where the page has no use for it', () => {
    for (const path of ['/', '/places', '/list/low', '/bin-k7f3qx', '/itm-t8bnc3?list=low']) {
      expect(isBrowsing(at(path)), path).toBe(true);
    }
    for (const path of ['/new', '/itm-t8bnc3/edit', '/move', '/stow/bin-k7f3qx', '/count', '/count/bin-k7f3qx', '/labels']) {
      expect(isBrowsing(at(path)), path).toBe(false);
    }
  });
});

describe('editing a thing that was opened from a list', () => {
  it('keeps the list on the way there and back', () => {
    expect(keepList(at('/itm-t8bnc3?list=low'), '/itm-t8bnc3/edit')).toBe('/itm-t8bnc3/edit?list=low');
    expect(keepList(at('/itm-t8bnc3/edit?list=low'), '/itm-t8bnc3')).toBe('/itm-t8bnc3?list=low');
  });

  it('changes nothing else', () => {
    expect(keepList(at('/bin-m4xw9a?in=bin-k7f3qx'), '/bin-m4xw9a')).toBe('/bin-m4xw9a');
    expect(keepList(at('/itm-t8bnc3?list=low'), '/itm-v5kj2y/edit')).toBe('/itm-v5kj2y/edit');
    expect(keepList(at('/itm-t8bnc3?list=low'), '/move?from=itm-t8bnc3')).toBe('/move?from=itm-t8bnc3');
    expect(keepList(at('/itm-t8bnc3'), '/itm-t8bnc3/edit')).toBe('/itm-t8bnc3/edit');
  });
});
