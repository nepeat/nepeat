import { randomUUID } from 'node:crypto';
import { SETTINGS } from './helpers.js';
import { scanForm } from './scan3d.js';
import { DAY, picture, png, type Home, type Payload } from './crossing-data.js';

export interface Call extends Payload {
  route: string;
  path: string;
  body?: unknown;
}

const NOBODY = (n: number) => 900_000_000 + n;
/** Names that nothing has, to compare the answers with. */
export const nobody = (other: Home): Home => {
  const id = (n: number) => ('n4th' + 'abcdefghjk'[n] + 'g').padEnd(26, 'z');
  return {
    ...other, tag: randomUUID(), loginId: NOBODY(17), marker: 'NOBODYHAS', bin: id(0), binCode: 'bin-n4thag', place: id(1), shelf: id(2), asset: id(3), assetCode: 'itm-n4thdg', food: id(4), manual: id(5), lent: id(6), serial: 'NOBODYHAS-SN-1', pairing: '24129507533',
    scan: randomUUID(), scanStill: randomUUID(), file: randomUUID(), hintPhoto: randomUUID(), orderFile: randomUUID(), invoice: 'NOBODYHAS-paper', order: NOBODY(1), line: NOBODY(2), openLine: NOBODY(3), arrival: NOBODY(4), product: NOBODY(5), attribute: NOBODY(6),
    script: NOBODY(7), pick: NOBODY(8), printer: NOBODY(9), station: NOBODY(10), job: NOBODY(11), request: randomUUID(), invite: NOBODY(12), userId: NOBODY(13), event: other.event + 100, loan: NOBODY(15), flowKey: randomUUID(), assistantId: NOBODY(16),
  };
};

const hex = 'a'.repeat(64);
const orderBody = { seller: 'x', orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null, currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [] };

/** How to call each route, with what belongs to somebody else in every place that can name something. */
export function calls(a: Home, o: Home): Call[] {
  const on = (route: string, path: string, body?: unknown, more: Partial<Call> = {}): Call => ({ route, path, ...(body !== undefined && { body }), ...more });
  const lot = { number: 'L1', date: DAY, kind: 'best_by', quantity: 9 };
  const placed = (id: string, path: string[]) => ({ id, path, state: 'stored', sighting: 'seen', lastSeenAt: 1 });
  const key = () => ({ headers: { 'idempotency-key': randomUUID() } });
  const pixel = { raw: png, headers: { 'content-type': 'image/png', 'content-length': String(png.length) } };
  const hint = () => {
    const form = new FormData();
    form.append('input', JSON.stringify({ note: 'mine now', empty: false, at: Date.now(), base: null, keepPhoto: false, remove: false }));
    return { raw: form, headers: { 'idempotency-key': randomUUID() } };
  };
  const label = () => {
    const form = new FormData();
    form.append('request', JSON.stringify({ mode: 'detect', codes: [{ text: o.serial, format: 'Code128', box: { x: 0, y: 0, width: 1, height: 1 } }, { text: '0ABCDE', format: 'Code128', box: { x: 0, y: 0, width: 1, height: 1 } }], confirmed: [] }));
    return { raw: form };
  };
  return [
    on('GET /api/things/:thing', `/api/things/${o.asset}`),
    on('GET /api/things/:thing', `/api/things/${o.binCode}`),
    on('GET /api/things/:thing', `/api/things/${o.binCode.slice(4)}`),
    on('GET /api/things/:thing/factory-login', `/api/things/${o.asset}/factory-login`),
    on('GET /api/products/:id', `/api/products/${o.product}`),
    on('GET /api/products/:id/history', `/api/products/${o.product}/history`),
    on('GET /api/products/:id/manuals', `/api/products/${o.product}/manuals`),
    on('GET /api/products/:id/things', `/api/products/${o.product}/things`),
    on('GET /api/orders/:id', `/api/orders/${o.order}`),
    on('GET /api/orders/:id/history', `/api/orders/${o.order}/history`),
    on('GET /api/orders/:id/files/:file', `/api/orders/${o.order}/files/${o.orderFile}`),
    on('GET /api/orders/:id/files/:file', `/api/orders/${a.order}/files/${o.orderFile}`),
    on('GET /api/picks/:id', `/api/picks/${o.pick}`),
    on('GET /api/picks/:id/preview', `/api/picks/${o.pick}/preview?revision=1&kind=nothing`),
    on('GET /api/scripts/:id{[0-9]{1,9}}', `/api/scripts/${o.script}`),
    ...[o.file, o.hintPhoto, o.orderFile, o.scan, o.scanStill].map((id) => on('GET /files/:id', `/files/${id}`)),
    ...[o.assetCode, o.asset, o.serial, `${SETTINGS.publicUrl.toUpperCase()}/${o.binCode.toUpperCase()}`].map((code) => on('GET /api/scan', `/api/scan?code=${encodeURIComponent(code)}`)),
    ...[o.marker, o.serial, o.assetCode, `${o.marker}-host`].map((text) => on('GET /api/search', `/api/search?q=${encodeURIComponent(text)}`)),
    on('GET /api/search', `/api/search?q=server&except=${o.asset}&places`),
    on('POST /api/search', '/api/search', { query: o.pairing }),
    on('POST /api/search', '/api/search', { query: o.pairing, exact: true }),
    on('GET /api/hints', `/api/hints?q=${o.marker}`),
    on('GET /api/pace', '/api/pace?timeZone=UTC'),
    on('GET /api/cat', '/api/cat'),
    on('PUT /api/cat/visit', '/api/cat/visit', { household: o.household }),
    on('PUT /api/cat', '/api/cat', { name: 'Bowtie', household: o.household }),
    ...['', '?disposals=1', '?activity=mine', '?activity=others', `?before=${o.event + 1}`].map((query) => on('GET /api/history', `/api/history${query}`)),
    ...['low', 'missing', 'to_scan', 'for_sale', 'in_use', 'unplaced', 'gone', 'dates'].map((list) => on('GET /api/things', `/api/things?list=${list}`)),
    ...['account', 'assistants', 'attributes', 'dates', 'household', 'household/invites', 'household/people', 'invoices', 'kinds', 'labels', 'loans', 'loans/borrowers', 'orders', 'overview', 'picks', 'print', 'print/font', 'print/pairs',
      'print/zebra', 'products', 'return-checks', 'scripts', 'session', 'suggestions', 'vendors'].map((name) => on(`GET /api/${name}`, `/api/${name}`)),
    on('POST /api/suggestions', '/api/suggestions', { action: 'apply', items: [{ id: o.file, version: hex }] }, key()),
    on('POST /api/things', '/api/things', { type: 'asset', name: 'mine', parent: o.bin }),
    on('POST /api/things', '/api/things', { type: 'asset', name: 'mine', product: { id: o.product } }),
    on('POST /api/things', '/api/things', { type: 'asset', name: 'mine', attributes: [{ id: o.attribute, value: 'x' }] }),
    on('POST /api/shelves', '/api/shelves', { parent: o.place, tiers: 1 }),
    on('PATCH /api/things/:thing', `/api/things/${o.asset}`, { name: 'mine now' }),
    on('PATCH /api/things/:thing', `/api/things/${a.manual}`, { product: { id: o.product } }),
    on('PATCH /api/things/:thing', `/api/things/${a.asset}`, { attributes: [{ id: o.attribute, value: 'x' }] }),
    on('DELETE /api/things/:thing', `/api/things/${o.manual}`),
    on('POST /api/things/:thing/note', `/api/things/${o.asset}/note`, { text: 'Check the batch', critical: true }),
    on('GET /api/tags', '/api/tags'),
    on('POST /api/tags/:id', `/api/tags/${o.tag}`, { name: `${o.marker} kit`, remove: true }),
    on('POST /api/things/:thing/tags/undo', `/api/things/${o.place}/tags/undo`, { undo: o.event }),
    on('POST /api/notes', '/api/notes', { items: [a.asset, o.asset], note: { text: 'Inspect before use' } }),
    on('POST /api/notes', '/api/notes', { undo: [{ id: o.asset, event: 1 }] }),
    on('POST /api/things/:thing/split', `/api/things/${o.bin}/split`, { version: hex, split: null }),
    on('POST /api/things/:thing/organizer', `/api/things/${o.bin}/organizer`, { version: hex, organizer: [{ columns: 8, height: 1 }] }),
    on('POST /api/things/:thing/organizer', `/api/things/${o.bin}/organizer`, { version: hex, grid: { rows: 3, columns: 6 } }),
    on('POST /api/things/:thing/move', `/api/things/${a.bin}/move`, { to: o.bin, drawer: 'A1' }),
    on('POST /api/things/:thing/move', `/api/things/${a.asset}/move`, { to: o.bin, compartment: 'A1' }),
    on('POST /api/things/:thing/move', `/api/things/${o.asset}/move`, { to: a.bin }),
    on('POST /api/things/:thing/move', `/api/things/${a.asset}/move`, { to: o.bin }),
    on('POST /api/things/:thing/move/undo', `/api/things/${o.bin}/move/undo`, { movedAt: 1 }),
    on('POST /api/things/:thing/stock/undo', `/api/things/${o.food}/stock/undo`, { usedAt: 1 }),
    on('POST /api/moves', '/api/moves', { items: [placed(o.asset, [o.place, o.bin])], to: { id: a.bin, path: [a.place] } }),
    on('POST /api/moves', '/api/moves', { items: [placed(a.asset, [a.place, a.bin])], to: { id: o.bin, path: [o.place] } }),
    on('POST /api/things/:thing/pick', `/api/things/${o.asset}/pick`, { inUse: true }),
    on('POST /api/things/:thing/lot', `/api/things/${o.food}/lot`, { action: 'take', lot, amount: 1 }),
    on('POST /api/things/:thing/stock', `/api/things/${o.food}/stock`, [{ by: -1, key: randomUUID() }]),
    on('POST /api/things/:thing/stock/count', `/api/things/${o.food}/stock/count`, { count: 1, was: 2 }),
    on('POST /api/things/:thing/restock', `/api/things/${o.food}/restock`, { add: 1 }),
    on('POST /api/things/:thing/liquidate', `/api/things/${o.asset}/liquidate`, { state: 'for_sale' }),
    on('POST /api/things/:thing/liquidate/undo', `/api/things/${o.asset}/liquidate/undo`, { event: o.event }),
    on('POST /api/things/:thing/count', `/api/things/${o.bin}/count`, { startedAt: Date.now() + 5000, seen: [] }),
    on('POST /api/things/:thing/count', `/api/things/${a.bin}/count`, { startedAt: Date.now() + 5000, seen: [o.asset] }),
    on('POST /api/things/:thing/files', `/api/things/${o.asset}/files?kind=photo`, undefined, pixel),
    on('POST /api/things/:thing/hint', `/api/things/${o.bin}/hint`, undefined, hint()),
    on('POST /api/things/:thing/rack-photo', `/api/things/${o.shelf}/rack-photo`, undefined, hint()),
    on('POST /api/things/:thing/rack-photo/undo', `/api/things/${o.shelf}/rack-photo/undo`, { photo: o.file }, key()),
    on('POST /api/things/:thing/rack-photo/adjust', `/api/things/${o.shelf}/rack-photo/adjust`, { photo: o.file, revision: hex, boxes: [] }, key()),
    on('DELETE /api/files/:id', `/api/files/${o.file}`),
    on('DELETE /api/files/:id', `/api/files/${o.orderFile}`),
    on('POST /api/disposals', '/api/disposals', { day: DAY, entries: [{ id: o.food, path: [o.place, o.bin], lot, amount: 1 }] }),
    on('POST /api/disposals/undo', '/api/disposals/undo', { events: [o.event] }),
    on('POST /api/attributes', '/api/attributes', { name: '', type: 'text' }),
    on('PATCH /api/attributes/:id', `/api/attributes/${o.attribute}`, { name: 'Mine' }),
    on('DELETE /api/attributes/:id', `/api/attributes/${o.attribute}`, { things: 1 }),
    on('PUT /api/manuals', '/api/manuals', { manual: a.manual, thing: o.asset }),
    on('PUT /api/manuals', '/api/manuals', { manual: o.manual, thing: a.asset }),
    on('PUT /api/manuals', '/api/manuals', { manual: a.manual, product: o.product }),
    on('DELETE /api/manuals', '/api/manuals', { manual: o.manual, thing: o.asset }),
    on('DELETE /api/manuals', '/api/manuals', { manual: o.manual, product: o.product }),
    on('PUT /api/products/:id/scan', `/api/products/${o.product}/scan`, undefined, scanForm()),
    on('PUT /api/products/:id/scan', `/api/products/${a.product}/scan`, undefined, scanForm(undefined, undefined, o.scan)),
    on('DELETE /api/products/:id/scan/:scan', `/api/products/${o.product}/scan/${o.scan}`),
    on('DELETE /api/products/:id/scan/:scan', `/api/products/${a.product}/scan/${o.scan}`),
    on('POST /api/products', '/api/products', { name: '' }),
    on('PUT /api/products/:id', `/api/products/${o.product}`, { name: 'Mine' }),
    on('DELETE /api/products/:id', `/api/products/${o.product}`),
    on('POST /api/orders', '/api/orders', { ...orderBody, lines: [{ description: 'x', quantity: 1, unitMinor: null, lineMinor: null, productId: o.product }] }),
    on('PUT /api/orders/:id', `/api/orders/${o.order}`, { ...orderBody, lines: [{ description: 'x', quantity: 1, unitMinor: null, lineMinor: null, productId: null }] }),
    on('DELETE /api/orders/:id', `/api/orders/${o.order}`),
    on('POST /api/orders/:id/files', `/api/orders/${o.order}/files?name=x`, undefined, pixel),
    on('DELETE /api/orders/:id/files/:file', `/api/orders/${o.order}/files/${o.orderFile}`),
    on('DELETE /api/orders/:id/files/:file', `/api/orders/${a.order}/files/${o.orderFile}`),
    on('GET /api/invoices/:paper', `/api/invoices/${o.invoice}`),
    on('GET /api/invoices/:paper/file', `/api/invoices/${o.invoice}/file`),
    on('POST /api/invoices/:paper/pair', `/api/invoices/${o.invoice}/pair`, { order: a.order, version: hex, sentAt: 1, use: [] }),
    on('POST /api/invoices/:paper/pair', `/api/invoices/${a.invoice}/pair`, { order: o.order, version: hex, sentAt: 1, use: [] }),
    on('POST /api/invoices/:paper/order', `/api/invoices/${o.invoice}/order`, { ...orderBody, lines: [{ description: 'x', quantity: 1, unitMinor: null, lineMinor: null, productId: null }] }),
    on('POST /api/invoices/:paper/dismiss', `/api/invoices/${o.invoice}/dismiss`),
    on('POST /api/invoices/:paper/restore', `/api/invoices/${o.invoice}/restore`),
    on('DELETE /api/invoices/:paper/order/:order', `/api/invoices/${o.invoice}/order/${o.order}`),
    on('DELETE /api/invoices/:paper/order/:order', `/api/invoices/${a.invoice}/order/${o.order}`),
    on('POST /api/orders/:id/checks', `/api/orders/${o.order}/checks`, { arrival: o.arrival, version: hex, result: 'passed' }),
    on('POST /api/orders/:id/checks', `/api/orders/${a.order}/checks`, { arrival: o.arrival, version: hex, result: 'passed' }),
    on('POST /api/orders/:id/flow', `/api/orders/${o.order}/flow`, { as: 'asset', line: o.openLine, parent: a.bin, version: hex, serialNumber: 'ZZ-9', identifiers: [] }, key()),
    on('POST /api/orders/:id/flow/undo', `/api/orders/${o.order}/flow/undo`, { requestId: o.flowKey }, key()),
    on('POST /api/orders/:id/flow/undo', `/api/orders/${a.order}/flow/undo`, { requestId: o.flowKey }, key()),
    on('POST /api/orders/:id/lines/:line/receive', `/api/orders/${o.order}/lines/${o.openLine}/receive`, { as: 'asset', name: 'x', parent: a.bin }),
    on('POST /api/orders/:id/lines/:line/receive', `/api/orders/${a.order}/lines/${o.openLine}/receive`, { as: 'asset', name: 'x', parent: a.bin }),
    on('POST /api/orders/:id/lines/:line/receive', `/api/orders/${a.order}/lines/${a.openLine}/receive`, { as: 'asset', name: 'x', parent: o.bin }),
    on('POST /api/orders/:id/lines/:line/things', `/api/orders/${a.order}/lines/${a.openLine}/things`, { thing: o.asset }),
    on('POST /api/orders/:id/lines/:line/things', `/api/orders/${o.order}/lines/${o.openLine}/things`, { thing: a.asset }),
    on('DELETE /api/orders/:id/lines/:line/things/:thing', `/api/orders/${a.order}/lines/${a.line}/things/${o.asset}`),
    on('POST /api/picks', '/api/picks', { target: { id: o.pick }, items: [] }),
    on('POST /api/picks', '/api/picks', { target: { name: 'mine' }, items: [{ id: o.asset, quantity: 1 }] }),
    on('POST /api/picks/:id', `/api/picks/${o.pick}`, { kind: 'rename', revision: 1, name: 'mine' }),
    on('POST /api/picks/:id', `/api/picks/${a.pick}`, { kind: 'mark', id: o.asset, revision: 1, quantity: 1 }),
    on('POST /api/loans/:thing', `/api/loans/${o.asset}`, { borrower: 'me', version: hex }),
    on('POST /api/loans/:thing/return', `/api/loans/${o.lent}/return`, { loan: o.loan, to: null }),
    on('POST /api/loans/:thing/return', `/api/loans/${a.lent}/return`, { loan: a.loan, to: o.bin }),
    on('POST /api/loans/:thing/undo', `/api/loans/${o.lent}/undo`, { loan: o.loan }),
    on('POST /api/print/fold', '/api/print/fold', { code: 'bin-example', name: 'Sponges' }),
    on('GET /api/print/recent', '/api/print/recent'),
    on('POST /api/print/batch', '/api/print/batch', { reprint: [o.job], printerId: 1 }),
    on('PUT /api/print/item-label', '/api/print/item-label', { value: 'id' }),
    on('POST /api/print/jobs', '/api/print/jobs', { request: randomUUID(), thing: o.asset, length: 42, picture }),
    on('POST /api/print/jobs', '/api/print/jobs', { request: randomUUID(), thing: a.asset, length: 42, picture, printerId: o.printer }),
    on('POST /api/print/jobs', '/api/print/jobs', { request: randomUUID(), thing: `prn-${o.printer}`, length: 42, picture }),
    on('POST /api/print/answers', '/api/print/answers', { answer: 'cancel', jobs: [{ id: o.job, attempt: 1, state: 'waiting' }] }),
    on('POST /api/print/answers', '/api/print/answers', { answer: 'stop', requests: [o.request] }),
    on('POST /api/print/answers', '/api/print/answers', { answer: 'print', printerId: 1, jobs: [{ id: o.job, attempt: 1, state: 'waiting' }] }),
    on('POST /api/print/daemons', '/api/print/daemons', { id: o.station, name: 'Cellar' }),
    on('DELETE /api/print/daemons/:id', `/api/print/daemons/${o.station}`),
    on('POST /api/print/daemons/pairing', '/api/print/daemons/pairing', { code: 'ABCDEFGHJKMN' }),
    on('POST /api/print/daemons/pair', '/api/print/daemons/pair', { code: 'ABCDEFGHJKMN', fingerprint: 'a'.repeat(43), name: 'x' }),
    on('POST /api/print/printers', '/api/print/printers', { name: 'Other', kind: 'zebra', connection: 'network', daemonId: o.station, address: '192.168.1.51', dpi: 203, serialNumber: null }),
    on('POST /api/print/printers', '/api/print/printers', { id: o.printer, name: 'Other', kind: 'zebra', connection: 'network', daemonId: a.station, address: '192.168.1.52', dpi: 203, serialNumber: null }),
    on('POST /api/print/zebra', '/api/print/zebra', { daemonId: o.station, request: { action: 'inspect', address: '192.168.1.50' }, sealed: null }),
    on('PUT /api/session/household/:id', `/api/session/household/${o.household}`),
    on('POST /api/household', '/api/household', { action: 'promote', person: o.userId }, key()),
    on('POST /api/household', '/api/household', { action: 'handover', person: o.userId }, key()),
    on('POST /api/household', '/api/household', { action: 'rename', name: 'The Factory', country: 'Canada' }, key()),
    on('POST /api/household', '/api/household', { action: 'rename', name: a.household === 1 ? 'Home' : 'Elm Street', country: 'United States' }, key()),
    on('POST /api/household', '/api/household', { action: 'close', name: 'Wrong name' }, key()),
    on('POST /api/household', '/api/household', { action: 'leave' }, key()),
    on('POST /api/household/invites', '/api/household/invites', undefined),
    on('DELETE /api/household/invites/:id', `/api/household/invites/${o.invite}`),
    on('DELETE /api/household/people/:id', `/api/household/people/${o.userId}`),
    on('DELETE /api/assistants/:id', `/api/assistants/${o.assistantId}`),
    on('DELETE /api/logins/:id', `/api/logins/${o.loginId}`),
    on('POST /api/labels', '/api/labels', undefined, label()),
    on('POST /api/receipt-reading', '/api/receipt-reading', undefined, { raw: new FormData() }),
    on('POST /api/lookup', '/api/lookup', { query: `${o.marker} card`, scanned: false }),
    on('POST /api/lookup', '/api/lookup', { query: '012345678905', scanned: true }),
    on('POST /api/lookup/refine', '/api/lookup/refine', { query: `${o.marker} card`, scanned: false }),
    on('POST /api/scripts', '/api/scripts', { name: '', source: 'x' }),
    on('PUT /api/scripts/:id{[0-9]{1,9}}', `/api/scripts/${o.script}`, { name: 'Mine', source: 'return null' }),
    on('DELETE /api/scripts/:id{[0-9]{1,9}}', `/api/scripts/${o.script}`),
    on('POST /api/scripts/try', '/api/scripts/try', { source: 'return null', sample: '' }),
    on('POST /api/scripts/offer', '/api/scripts/offer', { codes: [], values: [] }),
    on('POST /api/scripts/write', '/api/scripts/write', { codes: [], values: [] }),
    on('GET /*', `/${o.binCode}`, undefined, { headers: { accept: 'text/html' } }),
    on('GET /*', `/orders/${o.order}`, undefined, { headers: { accept: 'text/html' } }),
    on('POST /oauth/question', '/oauth/question', { ticket: 'a'.repeat(43) }),
    on('POST /oauth/answer', '/oauth/answer', { ticket: 'a'.repeat(43), allow: null }),
    on('GET /oauth/authorize', '/oauth/authorize?x=1'),
    on('POST /auth/add-login', '/auth/add-login', { provider: 'none' }),
    on('POST /auth/test-provider', '/auth/test-provider', { household: o.household }),
    on('GET /api/household/removed', '/api/household/removed'),
    on('POST /api/household/removed', '/api/household/removed', { name: 'Nobody', at: 1 }),
    on('GET /api/household/sign-in', '/api/household/sign-in'),
    on('PUT /api/household/sign-in', '/api/household/sign-in', { name: 'Own', issuer: 'https://auth.example.org/', clientId: 'inventory', secret: 'invented', isOpen: false, group: '', writers: '' }),
    on('POST /api/household/sign-in/on', '/api/household/sign-in/on'),
    on('POST /api/household/sign-in/off', '/api/household/sign-in/off'),
    on('DELETE /api/household/sign-in', '/api/household/sign-in'),
  ];
}
export const OPEN = [
  'GET /about',
  'GET /.well-known/oauth-authorization-server', 'GET /.well-known/oauth-protected-resource', 'GET /.well-known/oauth-protected-resource/mcp', 'GET /healthz', 'GET /readyz', 'GET /icon.svg', 'GET /apple-touch-icon.png',
  'GET /manifest.webmanifest', 'GET /assets/*', 'GET /splash/:file{[\\w-]+\\.(js|svg|woff2)}', 'GET /auth/sign-in', 'GET /auth/invite', 'POST /auth/invite', 'GET /auth/callback', 'GET /auth/callback/home/:household{[1-9]\\d{0,8}}', 'GET /auth/home/:address', 'POST /auth/home/:address', 'POST /auth/sign-out', 'POST /oauth/register', 'POST /oauth/token',
  'POST /api/daemon/challenge', 'POST /api/daemon/pair', 'POST /api/daemon/token',
];
/** Tried below in a way of their own. */
export const APART = [
  'GET /admin', 'GET /admin/households', 'GET /admin/people', 'GET /admin/invite-codes', 'GET /admin/ux-preview', 'GET /admin/ux-preview/game',
  'GET /api/admin', 'GET /api/admin/build', 'GET /api/admin/people', 'GET /api/admin/invites',
  'GET /api/admin/invalid-codes', 'POST /api/admin/invites',
  'DELETE /api/admin/invites/:id', 'PUT /api/admin/homes/:id/premium', 'PUT /api/admin/homes/:id/sign-in', 'PUT /api/admin/homes/:id',
  'ALL /mcp', 'GET /api/changes', 'GET /api/print/socket', 'POST /api/daemon/poll', 'POST /api/daemon/status',
  'POST /api/daemon/result', 'POST /api/daemon/zebra/poll', 'POST /api/daemon/zebra/result', 'PUT /mcp/photo',
];
