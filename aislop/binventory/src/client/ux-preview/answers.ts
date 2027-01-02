import type { api } from '../api.js';
import {
  ago, beans, cables, car, dayIn, detailOf, drill, FRAMES, garage, history, house, basement, kitchen, lent, lentPart, manual, milk, organizers, overview,
  rackOf, referTo, screws, server, types, usedUp, usedUpFood,
} from './data.js';

type Api = typeof api;
/** Invented data in the shape that the app expects for this call. */
const as = <Name extends keyof Api>(_: Name, data: Awaited<ReturnType<Api[Name]>>) => data;

const everything = [house, garage, basement, kitchen, car, cables, drill, server, screws, beans, milk, usedUp, usedUpFood, manual, lent, lentPart];
const page = <T>(rows: T[]) => ({ rows, total: rows.length });
export const shelf = rackOf(FRAMES[0]!, 4);

export const HOMES = [{ id: 1, name: 'Maple Lodge', role: 'owner' as const }, { id: 2, name: 'Cedar Cottage', role: 'member' as const }];
export const INVITES = as('invites', page([
  { id: 1, code: 'K7QF3X', link: 'https://binventory.example.com/auth/invite#K7QF3X', createdBy: 'Kim', createdAt: ago(1), expiresAt: ago(-6), status: 'open', role: 'member', usedBy: null },
  { id: 2, code: 'P4TN8R', link: null, createdBy: 'Kim', createdAt: ago(20), expiresAt: ago(13), status: 'used', role: 'writer', usedBy: 'Robin' },
  { id: 3, code: 'H9VC5D', link: null, createdBy: 'Kim', createdAt: ago(40), expiresAt: ago(33), status: 'expired', usedBy: null },
  { id: 4, code: 'M2JB7S', link: null, createdBy: 'Kim', createdAt: ago(41), expiresAt: ago(34), status: 'canceled', usedBy: null },
]));
export const LISTS = as('pickLists', [
  { id: 1, name: 'Bring upstairs', creator: 1, closedAt: null, entries: [drill.id], gathered: 1, total: 4 },
  { id: 2, name: 'Camping trip', creator: 1, closedAt: null, entries: [], gathered: 0, total: 0 },
]);

const ANSWERS: Record<string, unknown> = {
  '/api/session': { name: 'Kim', publicUrl: location.origin, households: HOMES } satisfies Awaited<ReturnType<Api['session']>>,
  '/api/overview': as('overview', {
    loans: 2, dates: { past: 1, soon: 2 }, returns: { orders: 1, first: dayIn(4) }, places: [house, garage, basement, kitchen, car, cables],
    lists: { low: 2, missing: 1, to_scan: 3, dates: 1, for_sale: 1, in_use: 2, unplaced: 1, gone: 4 },
  }),
  '/api/print': overview,
  '/api/print/pairs': as('labelPairs', [{ bin: referTo(cables), consumable: referTo(screws) }]),
  '/api/picks': LISTS,
  '/api/tags': as('tags', [{ id: '1', name: 'Workshop', count: 3 }, { id: '2', name: 'Spare parts', count: 8 }]),
  '/api/products': as('products', types),
  '/api/products/1/manuals': as('productManuals', [manual]),
  '/api/vendors': as('vendors', ['Example', 'Example Hardware']),
  '/api/kinds': as('kinds', ['Manual', 'Paper', 'Book']),
  '/api/labels': as('photoService', { host: 'api.example.com' }),
  '/api/attributes': as('attributes', [
    { id: 1, name: 'Scanned', type: 'boolean', things: 2 }, { id: 2, name: 'Color', type: 'text', things: 5 }, { id: 3, name: 'Weight in kg', type: 'number', things: 1 },
  ]),
  '/api/invoices': as('invoices', [
    { paper: '31', title: 'Network cards and cable', seller: 'Example Surplus', purchaseDate: dayIn(-3), currency: 'USD', totalMinor: 5800, sentAt: ago(1), state: 'waiting' },
    { paper: '30', title: 'Paint and brushes', seller: 'Example Hardware', purchaseDate: dayIn(-9), currency: 'USD', totalMinor: 3240, sentAt: ago(2), state: 'dismissed' },
  ]),
  '/api/loans': as('loans', [lent, lentPart]),
  '/api/loans/borrowers': as('borrowers', ['Robin', 'Sam', 'Alex']),
  '/api/history': as('history', history),
  '/api/household/people': as('household', {
    name: HOMES[0]!.name, country: 'Canada', role: 'owner', invites: [{ id: 1, expiresAt: ago(-6) }],
    people: [{ id: 1, name: 'Kim', admin: true, emails: ['kim@example.com'] }, { id: 2, name: 'Robin', admin: false, emails: ['robin@example.com'] }, { id: 3, name: 'Alex', admin: false, restricted: true, emails: ['alex@example.com'] }],
  }),
  '/api/household/invites': INVITES,
  '/api/household/removed': as('removedPeople', [{ name: 'Alex', at: 1 }]),
  '/api/household/sign-in': as('ownSignIn', {
    provider: { name: 'Authentik', issuer: 'https://auth.example.org/application/o/inventory/', clientId: 'inventory', isOpen: true, group: '', writers: '', state: 'on' },
    callback: 'https://inventory.example.com/auth/callback/home/1', page: 'https://inventory.example.com/auth/home/k7m2p9x4q8w3t6bz',
    onlyWay: 1, assistants: [], confirm: null,
  }),
  '/api/assistants': as('assistants', [
    { id: 1, name: 'Desk assistant', access: 'change', createdAt: ago(30), lastUsedAt: ago(1), expiresAt: ago(-60), revokedAt: null },
  ]),
  '/api/scripts/offer': as('wouldScriptHelp', { isUseful: true }),
  '/api/hints': page([]),
  '/api/lookup': as('lookup', {
    refine: false, sources: [{ name: 'Open Library', status: 'empty' }, { name: 'Wikidata', status: 'found', credit: 'CC0' }],
    offers: [
      { field: 'vendor', value: 'Example', sources: ['Wikidata'], preferred: true }, { field: 'name', value: 'Cordless drill', sources: ['Wikidata'], preferred: true },
      { field: 'model', value: 'CD-18', sources: ['Wikidata'] },
    ],
  }),
};

function look({ pathname, searchParams }: URL, query = searchParams.get('q') ?? '') {
  const words = query.toLowerCase().split(' ').filter(Boolean);
  if (pathname === '/api/search') return page(everything.filter(({ name }) => words.every((word) => name.toLowerCase().includes(word))));
  if (pathname === '/api/scan') return everything.filter(({ code }) => code === searchParams.get('code'));
  const [, , , id, part] = pathname.split('/');
  if (part === 'factory-login') return as('factoryLogin', { username: 'admin', password: 'example-password', hostname: 'SRV-123456789' });
  if (id === shelf.shelf.id) return detailOf(shelf.shelf, { contents: shelf.levels.map(({ level }) => level), racks: [shelf] });
  if (id && organizers.has(id)) return organizers.get(id);
  const about = everything.find((each) => each.id === id || each.code === id);
  return about && detailOf(about, { contents: everything.filter(({ parent }) => parent === about.id) });
}

const REFUSED = 'Nothing is saved or sent here.';
/** Questions that change nothing, although they are sent like a change. */
const ASKS = ['/api/search', '/api/lookup', '/api/scripts/offer'];

/** What the invented server says. It takes no changes. */
export function answer(method: string, url: URL, body: unknown): Response {
  const { pathname } = url;
  if (method !== 'GET' && !ASKS.includes(pathname)) return Response.json({ error: REFUSED }, { status: 400 });
  const query = typeof body === 'string' && pathname === '/api/search' ? (JSON.parse(body) as { query: string }).query : undefined;
  const found = ANSWERS[pathname] ?? look(url, query);
  return found === undefined ? Response.json({ error: 'Not found' }, { status: 404 }) : Response.json(found);
}
