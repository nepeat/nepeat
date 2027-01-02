import { randomBytes, randomUUID } from 'node:crypto';
import { createCanvas } from '@napi-rs/canvas';
import { asMember, inHousehold } from '../src/server/households.js';
import { keepSent } from '../src/server/invoices.js';
import { openDirectory } from '../src/server/directory.js';
import { sentInvoice } from '../src/shared/invoices.js';
import { createSession, hash, sessionCookie } from '../src/server/sessions.js';
import type { Order } from '../src/shared/orders.js';
import { pictureBytes } from '../src/shared/printers.js';
import type { ProductDetail, Thing, ThingDetail } from '../src/shared/types.js';
import { MAIN, SETTINGS, type TestApp } from './helpers.js';
import { glb, scanForm } from './scan3d.js';

export type Site = ReturnType<TestApp['open']>;
export type Home = Awaited<ReturnType<typeof fill>>;
export const DAY = '2026-05-01';
export const picture = Buffer.alloc(pictureBytes(42)).toString('base64');
export const json = { 'content-type': 'application/json' };
export const png = new Uint8Array(createCanvas(12, 8).toBuffer('image/png'));

export interface Payload {
  raw?: RequestInit['body'];
  headers?: Record<string, string>;
}

export function ask(site: Site, cookie: string | null, method: string, path: string, body?: unknown, more: Payload = {}) {
  return site.request(path, {
    method,
    headers: {
      ...(cookie && { cookie }), 'x-requested-with': 'XMLHttpRequest', origin: SETTINGS.publicUrl,
      ...(body !== undefined && json), ...more.headers,
    },
    body: more.raw ?? JSON.stringify(body),
  });
}

export async function newLogin({ db }: TestApp, name: string) {
  const user = await db.first<{ id: number }>('INSERT INTO users (name, created_at) VALUES (?, 1) RETURNING id', name);
  const login = await db.first<{ id: number }>(
    'INSERT INTO logins (user_id, issuer, subject, email, created_at, last_used_at) VALUES (?, ?, ?, ?, 1, 1) RETURNING id',
    user!.id, MAIN.key, name, `${name}@example.com`,
  );
  return { userId: user!.id, loginId: login!.id };
}

export async function fill({ db, directory }: TestApp, site: Site, marker: string, household: number, userId: number, loginId: number) {
  const cookie = sessionCookie(await createSession(db, loginId));
  const send = async <T>(method: string, path: string, body?: unknown, more: Payload = {}) => {
    const response = await ask(site, cookie, method, path, body, more);
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
    return (text && response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text) as T;
  };
  const add = (input: object) => send<Thing>('POST', '/api/things', input);
  const place = await add({ type: 'location', name: `${marker} cellar`, tags: [`${marker} kit`] });
  const [tag] = await send<{ id: string }[]>('GET', '/api/tags');
  const bin = await add({ type: 'bin', name: `${marker} tote`, parent: place.id, description: `${marker} lid` });
  const [shelf] = await send<Thing[]>('POST', '/api/shelves', { name: `${marker} rack`, parent: place.id, tiers: 2 });
  const product = await send<{ id: number }>('POST', '/api/products', { vendor: 'Example', name: `${marker} card`, model: 'NC-2', partNumbers: ['0ABCDE'] });
  const attribute = await send<{ id: number }>('POST', '/api/attributes', { name: 'Condition', type: 'text' });
  const serial = `${marker}-SN-1`;
  const pairing = household === 1 ? 'MT:Y.K9042C00KA0648G00' : 'MT:M5L90MP500K64J00000';
  const asset = await add({
    type: 'asset', name: `${marker} server`, parent: bin.id, serialNumber: serial, assetTag: 'HOME-0001', identifiers: ['AA:BB:CC:00:11:22'],
    product: { id: product.id },
    ...(household === 1 && { factoryLogin: { username: `${marker}-admin`, password: `${marker}-secret`, hostname: `${marker}-host` } }),
    attributes: [{ id: attribute.id, value: `${marker} fair` }, { name: 'Matter Code', type: 'text', value: pairing }],
  });
  const food = await add({ type: 'consumable', name: `${marker} beans`, parent: bin.id, food: true, barcode: '012345678905',
    lots: [{ number: 'L1', date: DAY, kind: 'best_by', quantity: 9 }] });
  const manual = await add({ type: 'asset', name: `${marker} manual`, oneOffKind: 'Manual', parent: bin.id });
  await send('PUT', '/api/manuals', { manual: manual.id, thing: asset.id });
  await send('PUT', '/api/manuals', { manual: manual.id, product: product.id });
  await db.run('UPDATE households SET premium = 1 WHERE id = ?', household);
  await send('PUT', `/api/products/${product.id}/scan`, undefined, scanForm(glb({ asset: { extras: { author: `${marker} studio` } } })));
  if (household !== 1) await db.run('UPDATE households SET premium = 0 WHERE id = ?', household);
  const { scan } = await send<ProductDetail>('GET', `/api/products/${product.id}`);
  const only = household === 1 ? ['Brass & Sons', 'Tuning fork', 'Tension'] : ['Quill Works', 'Inkwell', 'Shade'];
  await send('POST', '/api/products', { vendor: only[0], name: 'Spare', model: 'S-1', partNumbers: [] });
  await add({ type: 'asset', name: 'Spare', oneOffKind: only[1], parent: bin.id });
  await send('POST', '/api/attributes', { name: only[2], type: 'text' });
  if (household !== 1) await add({ type: 'consumable', name: 'Milk', parent: bin.id, food: true, lots: [{ number: 'L2', date: DAY, kind: 'best_by', quantity: 1 }] });
  const lent = await add({ type: 'asset', name: `${marker} lens`, parent: bin.id });
  const { lendVersion } = await send<ThingDetail & { lendVersion: string }>('GET', `/api/things/${lent.id}`);
  const loan = await send<{ id: number }>('POST', `/api/loans/${lent.id}`, { borrower: `${marker} Sam`, version: lendVersion });
  const upload = { raw: png, headers: { 'content-type': 'image/png', 'content-length': String(png.length) } };
  const file = await send<{ id: string }>('POST', `/api/things/${asset.id}/files?kind=photo&name=${marker}.png`, undefined, upload);
  const form = new FormData();
  form.append('input', JSON.stringify({ note: `${marker} on top`, empty: false, at: Date.now(), base: null, keepPhoto: false, remove: false }));
  form.append('photo', new File([png], 'photo.png', { type: 'image/png' }));
  await send('POST', `/api/things/${bin.id}/hint`, undefined, { raw: form, headers: { 'idempotency-key': randomUUID() } });
  const hintPhoto = (await send<ThingDetail>('GET', `/api/things/${bin.id}`)).hint?.photo?.id;
  if (!hintPhoto) throw new Error(`Household ${household} cannot read its own hint photo`);
  const empty = { paymentDate: null, billingAddress: `${marker} street`, shippingAddress: null, currency: 'USD', taxMinor: null, shippingMinor: null, totalMinor: null, fees: [] };
  let order = await send<Order>('POST', '/api/orders', {
    ...empty, seller: 'Example Surplus', orderNumber: `${marker}-1`, purchaseDate: DAY, returnBy: '2099-01-01',
    lines: ['one', 'two'].map((name) => ({ description: `${marker} ${name}`, quantity: 3, unitMinor: 100, lineMinor: 300, productId: product.id })),
  });
  const orderFile = await send<{ id: string }>('POST', `/api/orders/${order.id}/files?name=${marker}.png`, undefined, upload);
  const invoice = `${marker}-paper`;
  await asMember(household, userId, 'owner', () => keepSent({ db, userId, now: 1 }, openDirectory(directory), {
    paper: invoice, file: { size: png.length, body: new Blob([png]).stream() },
    invoice: sentInvoice.parse({
      title: `${marker} invoice`, kind: 'Bill', seller: `${marker} shop`, number: null, date: DAY, currency: 'USD', total: '3.00', lines: [],
      file: { name: `${marker}.png`, type: 'image/png', sha256: 'a'.repeat(64) },
    }),
  }));
  const flowKey = randomUUID();
  await send('POST', `/api/orders/${order.id}/flow`, { as: 'asset', line: order.lines[0]!.id, parent: bin.id, version: order.version, serialNumber: `${marker}-SN-2`, identifiers: [] }, { headers: { 'idempotency-key': flowKey } });
  order = await send<Order>('GET', `/api/orders/${order.id}`);
  const arrival = order.checks![0]!.arrival;
  const script = await send<{ id: number }>('POST', '/api/scripts', { name: 'Labels', source: `// ${marker}\nreturn null;`, sample: '', enabled: true });
  const pick = await send<{ id: number }>('POST', '/api/picks', { target: { name: `${marker} trip` }, items: [{ id: asset.id, quantity: 1 }] });
  const station = await send<{ id: number; key: string }>('POST', '/api/print/daemons', { name: 'Cellar' });
  const printer = await send<{ id: number }>('POST', '/api/print/printers', {
    name: 'Zebra', kind: 'zebra', connection: 'network', daemonId: station.id, address: '192.168.1.50', dpi: 203, serialNumber: 'XXZQ00000001',
  });
  const request = randomUUID();
  const job = await send<{ id: number }>('POST', '/api/print/jobs', { request, thing: asset.id, length: 42, picture });
  const invite = await send<{ id: number }>('POST', '/api/household/invites');
  await send('POST', `/api/things/${bin.id}/count`, { startedAt: Date.now() + 1000, seen: [asset.id] });
  const event = await inHousehold(household, () => db.first<{ id: number }>('SELECT max(id) AS id FROM events'));
  const token = `binv_at_${randomBytes(32).toString('base64url')}`;
  await db.run("INSERT INTO assistant_clients (id, name, redirects, auth_method, registered_by, created_at) VALUES (?, 'Workbench', '[]', 'none', 'x', 1)", marker);
  const connection = await db.first<{ id: number }>(
    `INSERT INTO assistant_tokens (login_id, token_hash, name, access, created_at, expires_at, client_id, resource, household_id)
     VALUES (?, ?, ?, 'change', 1, ?, ?, ?, ?) RETURNING id`,
    loginId, hash(marker), `${marker} helper`, Date.now() + 1e9, marker, `${SETTINGS.publicUrl}/mcp`, household,
  );
  await db.run('INSERT INTO assistant_credentials (access_hash, expires_at, token_id, refresh_hash) VALUES (?, ?, ?, ?)',
    hash(token), Date.now() + 1e9, connection!.id, hash(`${marker} refresh`));
  return {
    tag: tag!.id,
    marker, cookie, household, userId, loginId, bin: bin.id, binCode: bin.code, place: place.id, shelf: shelf!.id, asset: asset.id, assetCode: asset.code, food: food.id,
    manual: manual.id, lent: lent.id, serial, pairing, file: file.id, hintPhoto, order: order.id, line: order.lines[0]!.id, openLine: order.lines[1]!.id, arrival, orderFile: orderFile.id, invoice,
    product: product.id, attribute: attribute.id, script: script.id, pick: pick.id, printer: printer.id, station: station.id, stationKey: station.key, job: job.id, request,
    scan: scan!.id, scanStill: scan!.still, invite: invite.id, event: event!.id, loan: loan.id, flowKey, assistant: token, assistantId: connection!.id,
  };
}
