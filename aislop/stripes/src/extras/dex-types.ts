import { codeName } from '../protocol/code-types.js';

export type Shape = 'linear' | 'stacked' | 'matrix' | 'round' | 'postal';
export type Rarity = 'Common' | 'Uncommon' | 'Rare' | 'Legendary';

export interface Species {
  type: number;
  name: string;
  shape: Shape;
  rarity: Rarity;
  found: string;
}

const C: Rarity = 'Common', U: Rarity = 'Uncommon', R: Rarity = 'Rare', L: Rarity = 'Legendary';

/** Code types that are symbologies; signature capture, coupons and Scanlet are not. */
const TABLE: [number, Shape, Rarity, string][] = [
  [1, 'linear', C, 'Asset tags, badges and factory labels.'],
  [2, 'linear', U, 'Library cards, blood bags, old parcel slips.'],
  [3, 'linear', C, 'Shipping labels, tickets, warehouse shelves.'],
  [4, 'linear', R, 'Old photo lab envelopes and ticket stubs.'],
  [5, 'linear', L, 'Airline cargo paperwork of decades past.'],
  [6, 'linear', U, 'Outer cartons of goods.'],
  [7, 'linear', U, 'Parcel labels and electronics parts.'],
  [8, 'linear', C, 'Retail goods in North America.'],
  [9, 'linear', C, 'Small retail goods: cans, gum, cosmetics.'],
  [10, 'linear', U, 'Small packs sold outside North America.'],
  [11, 'linear', C, 'Retail goods nearly everywhere.'],
  [12, 'linear', R, 'Telephone equipment.'],
  [13, 'stacked', L, 'Rare medical and industrial labels.'],
  [14, 'linear', R, 'Shelf edge labels in shops.'],
  [15, 'linear', C, 'Pallets, cartons and meat labels with lots and dates.'],
  [16, 'linear', R, 'A second number system of UPC-E, seldom printed.'],
  [17, 'stacked', C, 'Boarding passes, ID cards, shipping labels.'],
  [18, 'stacked', L, 'Early stacked code, a few lab labels.'],
  [19, 'linear', U, 'Code 39 that carries lower case and symbols.'],
  [20, 'linear', L, 'A UPC variant hardly ever seen.'],
  [21, 'linear', R, 'Cartridge tape and record stock labels.'],
  [22, 'linear', U, 'The back cover of books.'],
  [24, 'linear', R, 'Japanese delivery slips and libraries.'],
  [25, 'linear', R, 'Blood and tissue donations.'],
  [26, 'stacked', R, 'Tiny labels on medicine and electronics.'],
  [27, 'matrix', C, 'Circuit boards, medicine packs, postage.'],
  [28, 'matrix', C, 'Posters, menus, Wi-Fi cards, payments.'],
  [29, 'stacked', R, 'The upper part of a composite code.'],
  [30, 'postal', R, 'Older United States mail.'],
  [31, 'postal', L, 'Older United States mail with tracking.'],
  [32, 'linear', R, 'Italian medicine packs.'],
  [33, 'linear', L, 'Blood bags, two fields read at once.'],
  [34, 'postal', R, 'Mail in Japan.'],
  [35, 'postal', R, 'Mail in Australia.'],
  [36, 'postal', R, 'Mail in the Netherlands.'],
  [37, 'round', U, 'The bullseye on UPS parcels.'],
  [38, 'postal', R, 'Mail in Canada.'],
  [39, 'postal', R, 'Mail in the United Kingdom.'],
  [40, 'stacked', L, 'Long documents split over several symbols.'],
  [48, 'linear', U, 'Fresh produce and coupons.'],
  [49, 'linear', R, 'Very small retail items.'],
  [50, 'linear', U, 'Weighed goods and coupons.'],
  [72, 'linear', U, 'Magazines and periodicals.'],
  [73, 'linear', R, 'Small periodicals.'],
  [74, 'linear', R, 'Small periodicals outside North America.'],
  [75, 'linear', U, 'Magazines outside North America.'],
  [80, 'linear', L, 'A supplement on the rarer UPC-E.'],
  [90, 'stacked', L, 'Telecom equipment labels.'],
  [113, 'linear', R, 'Old warehouse and postal sorting.'],
  [114, 'linear', R, 'Inventory and tickets in China.'],
  [136, 'linear', U, 'Books and magazines with a price.'],
  [137, 'linear', R, 'Small items with a price supplement.'],
  [138, 'linear', L, 'A very unusual pairing.'],
  [139, 'linear', C, 'Books with a printed price.'],
  [144, 'linear', L, 'A very unusual pairing.'],
  [154, 'stacked', L, 'Data split over several tiny symbols.'],
];

/** Composite codes: a small stacked part above a linear one. */
const COMPOSITES: [number[], Rarity, string][] = [
  [[81, 82, 83, 84, 85, 86, 87, 88], R, 'Medicine and fresh food, with extra data on top.'],
  [[89, 97, 98, 99, 100, 101, 102, 103, 104], L, 'Larger composite codes, mostly healthcare.'],
];

export const SPECIES: Species[] = [
  ...TABLE,
  ...COMPOSITES.flatMap(([types, rarity, found]) => types.map((type): [number, Shape, Rarity, string] => [type, 'stacked', rarity, found])),
].sort((a, b) => a[0] - b[0]).map(([type, shape, rarity, found]) => ({ type, name: codeName(type), shape, rarity, found }));
