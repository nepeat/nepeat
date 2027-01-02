import type { Page } from 'playwright-core';
import { encode } from 'uqr';
import { PAIR_CHANGED } from '../src/server/printing.js';
import { codeOf } from '../src/shared/codes.js';
import type { Cat, Mood } from '../src/shared/cat.js';
import type { HouseholdSignIn } from '../src/shared/household-sign-in.js';
import type { ThingInput } from '../src/shared/inputs.js';
import type { OrderDraft } from '../src/shared/orders.js';
import type { OwnAccount, Thing, ThingDetail } from '../src/shared/types.js';
import { setInsets, type Size } from '@aislop/frontend/shots/contact';
import { drawnLabel } from './drawn-label.js';
import { rackScene } from './rack-scene.js';
import type { Proposal, Suggestion, SuggestionChoice } from '../src/shared/suggestions.js';

interface Tools {
  call: (method: string, path: string, body?: unknown) => Promise<unknown>;
  find: (name: string) => Promise<string>;
  suggest: (rows: Proposal[]) => Promise<void>;
}

export async function data({ call, find, suggest }: Tools) {
  const add = (input: ThingInput) => call('POST', '/api/things', input) as Promise<Thing>;
  const garage = await find('Garage');
  const hidden = await add({ type: 'bin', name: 'Packing tote', parent: garage, hideWhenEmpty: true });
  const drive = await add({
    name: 'Spare drive', parent: garage, tags: ['Bench spares', 'Check first'],
    notes: [{ text: 'Batch B14 failed inspection. Check the serial number before use.', critical: true, ai: true, model: 'example/inspector-2' }],
  });
  const [stand, level] = await call('POST', '/api/shelves', { name: 'Project shelf', parent: garage, tiers: 2 }) as Thing[];
  const ammo = await add({ type: 'bin', name: 'Adapters', parent: level!.id, binColor: 'gray', binLook: 'ammo', tags: ['Field kit', 'Bench spares'] });
  for (const name of ['Cables', 'Plugs']) await add({ type: 'bin', name, parent: level!.id });
  for (const name of ['HDMI adapter', 'USB adapter']) await add({ type: 'asset', name, parent: ammo.id, tags: ['Field kit', 'Travel'] });
  const drawer = await add({
    type: 'bin', name: 'Small parts', parent: garage,
    organizer: [{ columns: 4, height: 1 }, { columns: 4, height: 1 }, { columns: 2, height: 2 }],
  });
  const [display, deck] = await call('POST', '/api/shelves', { name: 'Craft shelf', parent: garage, tiers: 2 }) as Thing[];
  const tower = await add({ type: 'bin', name: 'Paper tower', parent: deck!.id, organizer: Array.from({ length: 3 }, () => ({ columns: 1, height: 1 })) });
  for (const [place, name] of [['A1', 'Envelopes'], ['B1', 'Card stock'], ['C1', 'Tracing paper']] as const) {
    await add({ type: 'bin', name, parent: tower.id, drawer: place });
  }
  for (const [place, name] of [['A1', 'Nuts'], ['A2', 'Bolts'], ['B3', 'Washers'], ['C1', 'Clamps']] as const) {
    const part = await add({ type: 'bin', name, parent: drawer.id, drawer: place });
    if (place === 'B3') await add({ name: 'Brass washers', parent: part.id });
  }
  const toolbox = await add({
    type: 'bin', name: 'Electrical kit', parent: garage, binColor: 'yellow',
    toolbox: { slots: 4, cases: [{ name: 'Fuses' }, { name: 'Terminals' }, null, { name: 'Switches' }] },
  });
  const fuses = await find('Fuses');
  for (const [compartment, name] of [['A1', 'Glass 5 A'], ['A2', 'Glass 10 A'], ['B4', 'Blade 20 A']] as const) {
    await add({ type: 'consumable', name, quantity: 6, parent: fuses, compartment });
  }
  const clips = await add({ type: 'consumable', name: 'Spring clips', estimate: '>100', level: 'low', parent: fuses, compartment: 'B2' });
  await add({ type: 'consumable', name: 'Ring terminals', estimate: '50-100', parent: fuses, compartment: 'B3' });
  const frame = await add({
    type: 'bin', name: 'Signal organizer', parent: garage, binColor: 'black',
    organizer: [8, 8, 8, 8, 2, 2].map((columns) => ({ columns, height: columns === 2 ? 2 : 1 })),
  });
  const loose = await add({ type: 'bin', name: 'Switch caps', parent: frame.id, drawer: 'F1' });
  const { lendVersion } = await call('GET', `/api/things/${loose.code}`) as ThingDetail;
  const loan = await call('POST', `/api/loans/${loose.id}`, { borrower: 'Lio', version: lendVersion }) as { id: number };
  const leads = await add({ type: 'bin', name: 'Signal leads', parent: frame.id, drawer: 'F1' });
  await call('POST', `/api/loans/${loose.id}/return`, { loan: loan.id, to: frame.id });
  await add({ name: 'Signal coupler', parent: leads.id });
  await add({ name: 'Circuit relay', parent: fuses, compartment: 'B4' });
  const split = await add({ type: 'bin', name: 'Connectors', parent: garage, binColor: 'blue', split: { axis: 'across', cuts: [3] } });
  const { contents } = await call('GET', `/api/things/${split.code}`) as ThingDetail;
  await add({ name: 'Circuit plug', parent: contents[1]!.id });
  const meters = await add({ type: 'bin', name: 'Meters', parent: level!.id, binColor: 'gray' });
  const tester = await add({ name: 'Circuit tester', parent: meters.id });
  const tote = await find('Cable tote');
  const moved = await call('POST', `/api/things/${tester.id}/move`, { to: tote }) as Thing;
  await call('POST', `/api/things/${tester.id}/move/undo`, { movedAt: moved.lastSeenAt });
  const lamp = await add({ name: 'Bench lamp', parent: meters.id });
  const sold = await call('POST', `/api/things/${lamp.id}/liquidate`, { state: 'sold' }) as Thing;
  const pantry = await find('Pantry shelf');
  const tape = await add({ type: 'consumable', name: 'Masking tape', parent: garage, quantity: 1 });
  const nails = await add({ type: 'consumable', name: 'Nails', parent: garage, quantity: 140, description: 'Steel' });
  await call('PATCH', `/api/things/${nails.id}`, { name: 'Finishing nails', quantity: 90, description: '' });
  const empty = await add({ type: 'consumable', name: 'Twine', parent: garage, quantity: 1 });
  await call('POST', `/api/things/${empty.id}/liquidate`, { state: 'for_sale' });
  await call('POST', `/api/things/${empty.id}/pick`, { take: 1 });
  const date = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const food = await add({
    type: 'consumable', name: 'Oat bars', parent: pantry, food: true,
    lots: [
      { number: 'OB-08', date: date(-9), kind: 'best_by', quantity: 3 },
      { number: 'OB-14', date: date(-3), kind: 'best_by', quantity: 2 },
      { number: 'OB-29', date: date(6), kind: 'best_by', quantity: 8 },
    ],
  });
  const bin = (id: string) => codeOf({ id, type: 'bin' });
  const kites = await call('GET', `/api/things/${bin(await find('Kites'))}`) as ThingDetail;
  const [rack, ...levels] = await call('POST', '/api/shelves', { name: 'Workshop rack', parent: garage, tiers: 2 }) as Thing[];
  const bins = [];
  for (const [i, name] of ['Wire spools', 'Pulleys', 'Crimpers', 'Heat shrink', 'Bench leads', 'Fasteners'].entries()) {
    bins.push(await add({ type: 'bin', name, parent: levels[Math.floor(i / 3)]!.id }));
  }
  const scene = rackScene(bins, levels);
  const form = new FormData();
  form.set('photo', new Blob([new Uint8Array(scene.buffer)], { type: 'image/jpeg' }));
  form.set('input', JSON.stringify(scene.input));
  const { photo } = await call('POST', `/api/things/${rack!.id}/rack-photo`, form) as { photo: string };
  const picture = (i: number) => ({ photo, box: scene.input.bins[i]!.box });
  const source = 'Rack photo';
  const thing = bins[1]!.id;
  await suggest([
    { thing: bins[2]!.id, source, kind: 'bin', value: { binColor: 'green' }, picture: picture(2) },
    { thing, source, kind: 'name', value: 'Drive pulleys', picture: picture(1) },
    { thing, source, kind: 'label', value: 'code' },
    { thing, source, kind: 'place', value: levels[1]!.id },
  ]);
  const meter = await add({ product: { vendor: 'Example', name: 'Meter', model: 'M1' } });
  const meterType = meter.product!.id;
  await call('PUT', `/api/products/${meterType}`, { vendor: 'Example', name: 'Light meter', model: 'M2' });
  const sale = { ...receipt, seller: 'Elm Street Tools', purchaseDate: '2025-04-05', lines: [{ ...receipt.lines[0]!, description: 'Light meter' }] };
  const purchase = await call('POST', '/api/orders', sale) as { id: number };
  await call('PUT', `/api/orders/${purchase.id}`, { ...sale, shippingMinor: 900, totalMinor: 32900 });
  const spare = await call('POST', '/api/products', { name: 'Spare dial' }) as { id: number };
  await call('DELETE', `/api/products/${spare.id}`);
  return {
    meter: meter.code, meterType, purchase: purchase.id,
    top: kites.thing.path.at(-1)!.code, card: await find('Network card'),
    clips: clips.code, suggested: bins[2]!.code, loose: loose.code,
    tape: tape.code, nails: nails.code, empty: empty.code,
    rack: rack!.code, middle: bins[1]!.code, review: rackScene([bins[0]!, bins[3]!, bins[2]!, bins[1]!, bins[4]!], levels).buffer,
    bin: bin(tote), thing: codeOf({ id: await find('Cordless drill'), type: 'asset' }), moved, sold,
    drawer: drawer.code, tower: tower.code, display: display!.code, toolbox: toolbox.code, case: bin(fuses), shelf: bin(await find('Tower')),
    pantry: bin(pantry), food: food.code, date: date(60),
    ammo: ammo.code, stand: stand!.code, shelfLevel: level!.code, drive: drive.code, hidden: hidden.code,
  };
}

type Data = Awaited<ReturnType<typeof data>>;
interface Step {
  name: string;
  path: string | ((data: Data) => string);
  prepare?: (page: Page) => Promise<void>;
  sizes?: Size[];
  do: (page: Page, data: Data) => Promise<unknown>;
  crop?: string;
}

const receipt: OrderDraft = {
  seller: 'Example Surplus', orderNumber: 'EX-185', purchaseDate: '2025-06-02', paymentDate: null,
  billingAddress: null, shippingAddress: null, currency: 'EUR', taxMinor: null, shippingMinor: null,
  totalMinor: 32000, fees: [],
  lines: [{ description: 'NC-2 network card', quantity: 4, unitMinor: 8000, lineMinor: 32000, productId: null }],
};

async function scan(page: Page) {
  const { data: cells, size } = encode('NC-2', { border: 4 });
  await page.evaluate(`navigator.mediaDevices.getUserMedia = async () => {
    const frame = Object.assign(document.createElement('canvas'), { width: 720, height: 480 });
    const stream = frame.captureStream();
    const pen = frame.getContext('2d');
    pen.fillStyle = '#957556';
    pen.fillRect(0, 0, 720, 480);
    pen.fillStyle = 'white';
    pen.fillRect(180, 100, 360, 280);
    pen.fillStyle = 'black';
    const cells = ${JSON.stringify(cells)};
    const dot = 8;
    const start = 240 - ${size} * dot / 2;
    cells.forEach((row, y) => row.forEach((dark, x) => {
      if (dark) pen.fillRect(120 + start + x * dot, start + y * dot, dot, dot);
    }));
    return stream;
  }`);
  await page.getByRole('button', { name: 'Open camera' }).click();
  await page.getByRole('list', { name: 'Matches' }).getByText('Network card', { exact: false }).first().waitFor();
}

async function placeCats(page: Page) {
  await page.addInitScript(`let seed = 1; Math.random = () => (seed = seed * 16807 % 2147483647) / 2147483647;`);
  await page.route('**/splash/*.js', async (route) => {
    await page.locator('main').waitFor({ state: 'attached' });
    await page.evaluate('document.fonts.ready');
    await route.continue();
  });
}

function withCat(mood: Mood, up = false) {
  return async (page: Page) => {
    const cat: Cat = {
      name: 'Emma', seat: 'bin', mood, day: '2026-06-02', task: 'Put 5 things away', done: 3, goal: 5,
      level: up ? 5 : 8, points: up ? 240 : 817,
    };
    await page.route('**/api/cat**', (route) => route.fulfill({ json: { cat, up, snack: false } }));
  };
}

async function localSkip(page: Page) {
  let skipped: string | undefined;
  await page.route('**/api/suggestions', async route => {
    if (route.request().method() === 'POST') {
      skipped = (route.request().postDataJSON() as SuggestionChoice).items[0]!.id;
      return route.fulfill({ status: 204 });
    }
    const rows = await (await route.fetch()).json() as Suggestion[];
    await route.fulfill({ json: rows.filter(row => row.id !== skipped) });
  });
  await page.route('**/api/overview*', async route => {
    const overview = await (await route.fetch()).json();
    await route.fulfill({ json: { ...overview, suggestions: overview.suggestions - Number(!!skipped) } });
  });
}

async function household(page: Page) {
  const at = Date.now();
  await page.route('**/api/household/people', (route) => route.fulfill({ json: {
    name: 'Home', country: 'United States', role: 'owner', invites: [{ id: 3, expiresAt: at + 6 * 86_400_000 }],
    people: [{ id: 1, name: 'demo', admin: true, emails: ['demo@example.com'] }, { id: 2, name: 'friend', admin: false, emails: ['friend@example.com'] }, { id: 3, name: 'visitor', admin: false, restricted: true, emails: ['visitor@example.com'] }],
  } }));
  const invite = { createdBy: 'demo', createdAt: at - 86_400_000, expiresAt: at + 6 * 86_400_000, code: 'abcdefghjkmn', link: 'https://inventory.example.com/join/abcdefghjkmn', usedBy: null };
  await page.route('**/api/household/invites?*', (route) => route.fulfill({ json: { total: 2, rows: [
    { ...invite, id: 3, status: 'open', role: 'member' }, { ...invite, id: 2, code: 'pqrstuvwxyz2', status: 'used', role: 'writer', usedBy: 'friend' },
  ] } }));
}

/** The same pages for somebody who may only move and count. */
async function asMember(page: Page) {
  await page.route((url) => !url.pathname.startsWith('/api/'), async (route) => {
    if (!route.request().isNavigationRequest()) return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace('data-role="owner"', 'data-role="member"') });
  });
  const session = await (await page.request.get('/api/session')).json() as { households: object[] };
  const households = session.households.map((home) => ({ ...home, role: 'member' }));
  await page.route('**/api/session', (route) => route.fulfill({ json: { ...session, households } }));
  await page.route('**/api/household/people', (route) => route.fulfill({ json: {
    name: 'Home', country: 'United States', role: 'member', invites: [],
    people: [{ id: 2, name: 'friend', admin: true, emails: [] }, { id: 1, name: 'demo', admin: false, restricted: true, emails: [] }],
  } }));
  await page.route('**/api/household/invites?*', (route) => route.fulfill({ json: { total: 0, rows: [] } }));
}

function foodActions(path: Step['path'], prepare: Step['do'], name: string | RegExp): Step[] {
  return ['food', 'confirm'].map((state) => ({
    name: state, path,
    async do(page, data) {
      await prepare(page, data);
      const button = page.getByRole('button', { name, exact: true });
      await button.evaluate((element) => element.scrollIntoView({ block: 'center' }));
      if (state === 'confirm') {
        await button.click();
        await page.getByRole('button', { name: /^Cancel\b/ }).first().waitFor();
      }
    },
  }));
}

export const tours: Record<string, Step[]> = {
  tags: [
    { name: 'empty', path: ({ stand }) => `/${stand}`, do: (p) => p.locator('main h1', { hasText: 'Project shelf' }).waitFor() },
    { name: 'assigned', path: ({ ammo }) => `/${ammo}`, do: (p) => p.locator('main h1', { hasText: 'Adapters' }).waitFor() },
    { name: 'picker', path: '/new?as=asset', do: async (p) => {
      await p.getByLabel('Name', { exact: true }).fill('Continuity tester');
      const add = p.getByRole('button', { name: 'Choose tag', exact: true });
      if (!await add.isVisible()) return;
      await add.click();
      await p.getByRole('option', { name: 'Field kit' }).waitFor();
    } },
    { name: 'results', path: ({ ammo }) => `/${ammo}`, do: async (p) => {
      await p.locator('main h1', { hasText: 'Adapters' }).waitFor();
      const tag = p.getByRole('link', { name: 'Field kit', exact: true });
      if (!await tag.isVisible()) return;
      await tag.click();
      await p.locator('main a.row', { hasText: 'USB adapter' }).waitFor();
    } },
    { name: 'all', path: '/', do: async (p) => {
      await p.getByRole('searchbox', { name: 'Search' }).waitFor();
      const tags = p.getByRole('link', { name: 'Tags', exact: true });
      if (!await tags.isVisible()) return;
      await tags.click();
      await p.locator('main .lists a', { hasText: 'Field kit' }).waitFor();
    } },
    { name: 'rename', path: ({ ammo }) => `/${ammo}`, do: async (p) => {
      await p.locator('main h1', { hasText: 'Adapters' }).waitFor();
      const tag = p.getByRole('link', { name: 'Field kit', exact: true });
      if (!await tag.isVisible()) return;
      await tag.click();
      await p.getByRole('button', { name: 'Rename', exact: true }).click();
      await p.getByLabel('New name').fill('Travel kit');
    } },
  ],
  suggestions: [
    { name: 'strip', path: ({ suggested }) => `/${suggested}`, do: (p) => p.getByRole('heading', { name: 'Crimpers' }).first().waitFor() },
    { name: 'list', path: '/suggestions', do: async (p) => {
      await p.getByRole('checkbox', { name: /green bin/ }).check();
      await p.getByRole('checkbox', { name: /Drive pulleys/ }).check();
      await p.getByRole('button', { name: 'Apply 2' }).waitFor();
      await p.getByRole('heading', { name: /Crimpers/ }).first().evaluate(el => el.scrollIntoView({ block: 'center' }));
    } },
    { name: 'skipped', path: '/suggestions', prepare: localSkip, do: async (p) => {
      await p.getByRole('button', { name: 'Skip', exact: true }).first().click();
      await p.getByRole('button', { name: 'Undo' }).waitFor();
      await p.getByRole('heading', { name: 'Suggestions 3' }).waitFor();
    } },
  ],
  cat: [
    { name: 'page', path: '/cat', prepare: withCat('content'), do: (p) => p.locator('.cat-seats').waitFor() },
    { name: 'sound', path: '/cat', prepare: withCat('content'), do: (p) => p.getByRole('switch').scrollIntoViewIfNeeded() },
    { name: 'rename', path: '/cat', prepare: withCat('content'), do: async (p) => {
      await p.getByRole('button', { name: 'Rename' }).click();
      await p.locator('dialog[open] input').waitFor();
    } },
    { name: 'level', path: '/', prepare: withCat('full', true), do: (p) => p.locator('.cat-news').waitFor() },
    { name: 'account', path: '/account', do: (p) => p.getByRole('checkbox', { name: 'Gamification' }).waitFor() },
    ...(['full', 'content', 'peckish', 'hungry', 'asleep'] as const).map((name): Step => ({
      name, path: '/cat', prepare: withCat(name), do: (p) => p.locator('.cat-window').waitFor(), sizes: ['closed'], crop: '.cat-window',
    })),
  ],
  logins: ['two', 'remove'].map((name): Step => ({
    name, path: '/account',
    async prepare(page) {
      await page.route('**/api/account', async (route) => {
        const account = await (await route.fetch()).json() as OwnAccount;
        const [login] = account.logins;
        await route.fulfill({ json: { ...account, logins: [login, { ...login!, id: login!.id + 1, provider: 'Authentik', email: 'demo@example.org', assistants: ['Workbench'] }] } });
      });
    },
    async do(page) {
      const button = page.getByRole('button', { name: 'Remove' }).last();
      await button.waitFor();
      await button.evaluate((element) => element.scrollIntoView({ block: 'center' }));
      if (name === 'two') return;
      await button.click();
      await page.locator('dialog[open]').waitFor();
    },
  })),
  splash: [
    { name: 'login', path: '/auth/sign-in', prepare: placeCats, do: async (p) => {
      await p.getByRole('button', { name: 'Login with Authentik' }).waitFor();
      await p.locator('canvas.ready').waitFor();
    } },
    { name: 'invite', path: '/auth/invite', prepare: placeCats, do: (p) => p.locator('canvas.ready').waitFor() },
    {
      name: 'assistant', path: '/oauth/authorize',
      async prepare(page) {
        await placeCats(page);
        await page.route('**/oauth/authorize', async (route) => {
          const url = new URL(route.request().url());
          url.search = new URLSearchParams({
            client_id: 'workbench', redirect_uri: 'https://assistant.example/connected', resource: `${url.origin}/mcp`,
            response_type: 'code', code_challenge_method: 'S256', code_challenge: 'a'.repeat(43),
          }).toString();
          const headers = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
          await route.fulfill({ response: await page.request.get(url.href, { headers }) });
        });
      },
      async do(page) {
        await page.getByRole('link', { name: 'Review assistant connection' }).waitFor();
        await page.locator('canvas.ready').waitFor();
      },
    },
  ],
  home: [{ name: 'reminders', path: '/', do: (p) => p.getByRole('group', { name: 'Reminders' }).getByRole('link', { name: /Lot dates/ }).waitFor() }],
  places: [
    { name: 'tree', path: '/places', do: (p) => p.locator('.tree').getByText('House', { exact: true }).waitFor() },
    {
      name: 'hidden', path: '/places',
      async do(page) {
        await page.getByLabel('Filter places').waitFor();
        const summary = page.locator('summary', { hasText: 'Hidden bins' });
        if (await summary.count()) {
          await summary.click();
          await page.locator('details').getByText('Packing tote', { exact: true }).waitFor();
        }
      },
    },
    { name: 'empty', path: ({ hidden }) => `/${hidden}`, do: (p) => p.getByRole('link', { name: 'Stow here' }).first().waitFor() },
    {
      name: 'switch', path: ({ hidden }) => `/${hidden}/edit`,
      async do(page) {
        const choice = page.getByRole('checkbox', { name: 'Ammo case' });
        await choice.waitFor();
        if ((page.viewportSize()?.height ?? 0) < 700) await choice.evaluate((input) => input.scrollIntoView({ block: 'center' }));
      },
    },
  ],
  bin: [
    { name: 'overview', path: ({ bin }) => `/${bin}`, do: (p) => p.getByRole('heading', { name: 'Cable tote' }).first().waitFor() },
    {
      name: 'more', path: ({ bin }) => `/${bin}`, sizes: ['closed'],
      async do(page) {
        await page.getByRole('button', { name: 'New item', exact: true }).waitFor();
        const more = page.locator('.more > button');
        if (await more.isVisible()) {
          await more.click();
          await page.locator('.more-pages').waitFor();
        }
      },
    },
    {
      name: 'added', path: ({ bin }) => `/${bin}`,
      async do(page, { bin }) {
        const { contents } = await (await page.request.get(`/api/things/${bin}`)).json() as ThingDetail;
        const cable = contents.find((thing) => thing.name === 'HDMI cable, 2 m')!;
        await page.route('**/api/things', (route) => route.fulfill({ json: cable }));
        await page.getByRole('button', { name: 'New item', exact: true }).click();
        const form = page.getByRole('dialog', { name: 'New item' });
        await form.getByRole('textbox', { name: 'Name', exact: true }).fill(cable.name);
        await form.getByRole('button', { name: 'Add', exact: true }).click();
        await page.getByText(/is in here now/).waitFor();
      },
    },
    {
      name: 'rotation', path: ({ bin }) => `/${bin}`, sizes: ['open', 'side'],
      prepare: (page) => setInsets(page, { top: 82 }),
      do: (p) => p.getByRole('heading', { name: 'Cable tote' }).first().waitFor(),
    },
    {
      name: 'contents', path: ({ bin }) => `/${bin}`,
      do: (p) => p.locator('a.row', { hasText: 'Ethernet cable' }).scrollIntoViewIfNeeded(),
    },
  ],
  thing: [
    {
      name: 'sell', path: ({ moved }) => `/${moved.code}`,
      async do(page, { moved }) {
        await page.getByText('Sell or get rid of it', { exact: true }).click();
        await page.route('**/liquidate', async (route) => {
          const thing = { ...moved, state: 'sold', parent: null, path: [] };
          await page.route(`**/api/things/${moved.code}`, async (get) => {
            const detail = await (await get.fetch()).json() as ThingDetail;
            await get.fulfill({ json: { ...detail, thing } });
          });
          await route.fulfill({ json: thing });
        });
        await page.getByRole('button', { name: 'Sold', exact: true }).click();
        await page.locator('button[aria-label="Sell?"], .notice-warn').first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
      },
    },
    {
      name: 'sold', path: ({ sold }) => `/${sold.code}`,
      do: (page) => page.locator('main .notice-warn').filter({ hasText: 'Sold' }).evaluate((el) => el.scrollIntoView({ block: 'center' })),
    },
    {
      name: 'moved', path: ({ moved }) => `/move?from=${moved.code}`,
      async do(page, { moved, bin }) {
        await page.route('**/move', (route) => route.fulfill({ json: moved }));
        const field = page.getByLabel('Code or name of the new place');
        await field.fill(bin);
        await field.press('Enter');
        await page.getByText('is now here:').waitFor();
      },
    },
    { name: 'returned-drawer', path: ({ loose }) => `/${loose}`, do: (p) => p.getByRole('heading', { name: 'Switch caps' }).first().waitFor() },
    {
      name: 'leaving', path: ({ bin }) => `/${bin}/edit`,
      async do(page) {
        await page.getByLabel('Name', { exact: true }).fill('Cable spares');
        await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Places', exact: true }).click();
        await page.getByRole('dialog', { name: 'Leave without saving?' }).or(page.getByLabel('Filter places')).first().waitFor();
      },
    },
    {
      name: 'conflict', path: ({ bin }) => `/${bin}/edit`,
      async do(page) {
        await page.getByLabel('Name', { exact: true }).fill('Cable spares');
        await page.route('**/api/things/*', async (route) => {
          if (route.request().method() === 'PATCH') {
            return route.fulfill({ status: 409, json: { error: 'This changed while you were editing it. Open it again to see the latest version.' } });
          }
          const response = await route.fetch();
          const detail = await response.json() as ThingDetail;
          await route.fulfill({ response, json: { ...detail, thing: { ...detail.thing, name: 'Spare leads' } } });
        });
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await page.getByText(/This changed while you were editing/).waitFor();
        const load = page.getByRole('button', { name: 'Load latest' });
        if (await load.count()) {
          await load.click();
          await page.getByRole('dialog', { name: 'Keep your changes?' }).waitFor();
        }
      },
    },
    {
      name: 'overdraw', path: ({ tape }) => `/${tape}`,
      async do(page) {
        await page.getByLabel('amount', { exact: true }).fill('5');
        await page.getByRole('button', { name: 'Take 5' }).waitFor();
      },
    },
    { name: 'correction', path: ({ nails }) => `/${nails}`, do: (page) => page.getByText('90 left', { exact: true }).first().waitFor() },
    { name: 'count', path: ({ nails }) => `/${nails}`, do: async (page) => {
      await page.getByText('90 left', { exact: true }).first().waitFor();
      await page.getByRole('main').getByRole('button', { name: 'Count', exact: true }).click({ timeout: 2000 }).catch(() => undefined);
    } },
    { name: 'edits', path: ({ nails }) => `/${nails}`, do: (page) => page.locator('.history').scrollIntoViewIfNeeded() },
    { name: 'out', path: ({ empty }) => `/${empty}`, do: (page) => page.locator('.title-line').getByText('Out', { exact: true }).waitFor() },
    {
      name: 'count-retry', path: ({ ammo }) => `/count/${ammo}`,
      async do(page) {
        await page.route('**/api/things/*/count', (route) => route.abort());
        for (const name of ['HDMI adapter', 'USB adapter']) await page.getByRole('checkbox', { name }).check();
        await page.getByRole('button', { name: 'Compare (2 ticked)' }).click();
        await page.getByRole('button', { name: 'Save count' }).click();
        await page.getByText(/^No connection/).waitFor();
        await page.reload();
        await page.getByRole('button', { name: /Save count|Compare \(2 ticked\)/ }).and(page.locator(':enabled')).waitFor();
      },
    },
    { name: 'estimate', path: ({ clips }) => `/${clips}`, do: (p) => p.getByRole('heading', { name: 'Spring clips' }).first().waitFor() },
    {
      name: 'amount', path: ({ clips }) => `/${clips}/edit`,
      async do(p) {
        const field = p.getByLabel(/^Quantity/).first();
        await field.waitFor();
        await field.evaluate((box) => box.scrollIntoView({ block: 'center' }));
      },
    },
    ...foodActions(({ food }) => `/${food}`, (p) => p.getByText('Sell or get rid of it', { exact: true }).click(), 'Threw it out'),
    {
      name: 'selection', path: ({ ammo }) => `/${ammo}`,
      async do(page) {
        await page.getByRole('button', { name: 'Select items', exact: true }).click();
        await page.getByRole('button', { name: 'Select all 2' }).click();
        await page.getByRole('button', { name: 'Move (2)', exact: true }).waitFor();
      },
    },
    {
      name: 'group-note', path: ({ ammo }) => `/${ammo}`,
      async do(page) {
        await page.getByRole('button', { name: 'Select items', exact: true }).click();
        await page.getByRole('button', { name: 'Select all 2' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('button', { name: 'Add note', exact: true }).click();
        await dialog.getByLabel('Note', { exact: true }).fill('Inspect connectors before use');
        await dialog.getByLabel('Critical').check();
      },
    },
    { name: 'asset', path: ({ thing }) => `/${thing}`, do: (p) => p.getByRole('heading', { name: 'Cordless drill' }).waitFor() },
    { name: 'warning', path: ({ drive }) => `/${drive}`, do: (p) => p.getByRole('heading', { name: 'Spare drive' }).waitFor() },
    {
      name: 'note', path: ({ drive }) => `/${drive}`,
      async do(page) {
        await page.getByRole('heading', { name: 'Spare drive' }).waitFor();
        await page.getByRole('button', { name: 'Edit note', exact: true }).click();
        await page.getByRole('dialog').getByLabel('Model').waitFor();
      },
    },
    {
      name: 'print', path: ({ thing }) => `/${thing}`,
      async do(page) {
        await page.getByRole('button', { name: 'Print', exact: true }).click();
        await drawnLabel(page);
      },
    },
  ],
  add: [
    { name: 'empty', path: '/new', do: (p) => p.getByLabel('Name', { exact: true }).waitFor() },
    {
      name: 'refresh', path: '/new',
      async do(page) {
        const name = page.getByLabel('Name', { exact: true });
        await name.fill('Soldering iron');
        await page.reload();
        await name.waitFor();
        await name.evaluate((box) => box.scrollIntoView({ block: 'center' }));
      },
    },
    ...foodActions('/new?as=food', (p) => p.getByLabel('Name', { exact: true }).fill('Blueberries'), 'Add'),
    { name: 'asset', path: '/new?as=asset', do: (p) => p.getByLabel('Name', { exact: true }).fill('Soldering iron') },
    {
      name: 'note', path: '/new?as=asset',
      async do(page) {
        await page.getByLabel('Name', { exact: true }).fill('Spare drive');
        await page.getByRole('button', { name: 'Write note', exact: true }).click();
        await page.getByLabel('Note', { exact: true }).fill('Failed test. Set aside for recycling.');
        await page.getByLabel('Critical').check();
        await page.locator('.note-form').evaluate((box) => box.scrollIntoView({ block: 'center' }));
      },
    },
  ],
  stow: [
    { name: 'places', path: '/stow', do: (p) => p.getByRole('list', { name: 'Places' }).waitFor() },
    {
      name: 'matches', path: ({ bin }) => `/stow/${bin}`,
      async do(page) {
        await page.getByLabel('What are you putting in?').fill('USB');
        await page.getByRole('list', { name: 'Matches' }).getByText('USB-C to HDMI adapter').waitFor();
      },
    },
    {
      name: 'moved', path: ({ bin }) => `/stow/${bin}`,
      async do(page, { moved }) {
        await page.route('**/move', (route) => route.fulfill({ json: moved }));
        const field = page.getByLabel('What are you putting in?');
        await field.fill(moved.code);
        await field.press('Enter');
        await page.getByText('Stowed just now (1)').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      },
    },
    ...foodActions(({ bin }) => `/stow/${bin}`, (p) => p.getByLabel('What are you putting in?').fill('Oat'), /Oat bars/),
    { name: 'bin', path: ({ pantry }) => `/stow/${pantry}`, do: (p) => p.getByLabel('What are you putting in?').waitFor() },
    {
      name: 'dates', path: ({ food }) => `/${food}`,
      async do(page, { date }) {
        await page.getByRole('button', { name: 'Stow', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByLabel('Lot number').fill('OB-42');
        await dialog.getByLabel('Date', { exact: true }).fill(date);
        await dialog.getByRole('button', { name: 'Stow 1' }).waitFor();
      },
    },
    {
      name: 'stale-lot', path: ({ food }) => `/${food}`,
      async do(page) {
        await page.route('**/api/things/*/lot', (route) => route.fulfill({
          status: 409, json: { error: 'This lot changed. Check the latest count and place before trying again.' },
        }));
        await page.getByRole('button', { name: 'Take', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByLabel('How many to take?').fill('2');
        await dialog.getByRole('button', { name: 'Take 2' }).click();
        await dialog.getByText(/This lot changed/).waitFor();
      },
    },
  ],
  dates: foodActions('/list/dates', (p) => p.getByText('Lot OB-29').waitFor(), 'Throw out 3'),
  drawer: [
    { name: 'organizer', path: ({ drawer }) => `/${drawer}`, do: (p) => p.getByRole('button', { name: /^A1: Nuts/ }).waitFor() },
    { name: 'tower', path: ({ tower }) => `/${tower}`, do: (p) => p.getByRole('button', { name: /^A1: Envelopes/ }).waitFor() },
    { name: 'shelf', path: ({ display }) => `/${display}`, do: (p) => p.locator('.rack-full').scrollIntoViewIfNeeded() },
    { name: 'rows', path: '/new?as=organizer', async do(page) {
      await page.getByRole('button', { name: '60 drawers' }).click();
      await page.getByLabel('Rows A–J').selectOption('3');
      await page.getByLabel('Drawers across A–C').selectOption('1');
      await page.locator('.row-preview').evaluate(el => el.scrollIntoView({ block: 'center' }));
    } },
  ],
  toolbox: [{ name: 'cases', path: ({ toolbox }) => `/${toolbox}`, do: (p) => p.getByRole('link', { name: /^Case 1: Fuses/ }).waitFor() }],
  ammo: [
    { name: 'front', path: ({ ammo }) => `/${ammo}`, do: (p) => p.getByRole('heading', { name: 'Adapters', exact: true }).first().waitFor() },
    { name: 'shelf', path: ({ stand }) => `/${stand}`, do: (p) => p.getByRole('list', { name: 'Project shelf from the front' }).first().waitFor() },
    {
      name: 'choice', path: ({ ammo }) => `/${ammo}/edit`,
      async do(page) {
        const colors = page.getByText('Bin color', { exact: true });
        await colors.waitFor();
        await colors.evaluate((legend) => legend.scrollIntoView({ block: 'center' }));
      },
    },
  ],
  case: [{ name: 'compartments', path: (d) => `/${d.case}`, do: (p) => p.getByRole('button', { name: /^A1: .*Glass/ }).waitFor() }],
  shelf: [{ name: 'levels', path: ({ shelf }) => `/${shelf}`, do: (p) => p.getByRole('list', { name: 'Tower from the front' }).waitFor() }],
  rack: [
    { name: 'adjust', path: ({ rack }) => `/${rack}`, do: async p => {
      await p.locator('.rack-roll button').first().click();
      await p.locator('.rack-review img').waitFor();
      const adjust = p.getByRole('button', { name: 'Adjust outlines' });
      if (!await adjust.count()) return;
      await adjust.click();
      await p.locator('.rack-adjust polygon.lit').waitFor();
    } },
    { name: 'on-bin', path: ({ middle }) => `/${middle}`, sizes: ['closed'], do: (p) => p.locator('.photo-target').waitFor() },
    { name: 'on-rack', path: ({ rack }) => `/${rack}`, sizes: ['closed'], do: (p) =>
      p.locator('.rack-tools').evaluate(el => el.scrollIntoView({ block: 'center' })) },
    { name: 'drawing', path: ({ rack }) => `/${rack}`, do: async (p) => {
      await p.locator('.rack-full .box').first().scrollIntoViewIfNeeded();
      await p.locator('.rack-full').first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
    } },
    { name: 'review', path: ({ rack }) => `/${rack}`, do: async (p, { review }) => {
      await p.locator('.rack-full .box').first().waitFor();
      const input = p.locator('.rack-tools input[type=file]').first();
      if (!await input.count()) return;
      await input.setInputFiles({ name: 'workshop.jpg', mimeType: 'image/jpeg', buffer: review });
      await p.locator('.rack-review .primary').waitFor();
    } },
    { name: 'found', path: '/?q=crimpers', do: async (p) => {
      await p.getByRole('link', { name: /Crimpers/ }).first().click();
      await p.getByRole('heading', { name: 'Crimpers' }).first().waitFor();
      if (!await p.locator('.photo-target').count()) return;
      await p.locator('.photo-target').click();
      await p.locator('.rack-review polygon.lit').waitFor();
    } },
    { name: 'live', path: ({ middle }) => `/${middle}`, do: async (p) => {
      await p.locator('.photo-target img').waitFor();
      const find = p.locator('.rack-tools').getByRole('button', { name: 'Find', exact: true });
      if (!await find.count()) return;
      await p.evaluate(`navigator.mediaDevices.getUserMedia = async () => {
        const source = document.querySelector('.photo-target img');
        await source.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: 1800, height: 1260 });
        const stream = canvas.captureStream();
        const pen = canvas.getContext('2d');
        pen.drawImage(source, 0, 0);
        pen.fillStyle = '#caa672';
        pen.fillRect(743, 284, 320, 147);
        return stream;
      }`);
      await find.click();
      await p.locator('.live-rack polygon.lit').waitFor();
    } },
  ],
  types: [
    {
      name: 'history', path: ({ meterType }) => `/types/${meterType}`,
      do: (p) => p.locator('main a.row', { hasText: 'Light meter' }).evaluate((row) => row.scrollIntoView({ block: 'center' })),
    },
    { name: 'rename', path: ({ meter }) => `/${meter}`, do: (p) => p.locator('main .history').scrollIntoViewIfNeeded() },
    { name: 'vendor', path: '/types?vendor=Example', do: (p) => p.getByRole('link', { name: /Network card/ }).waitFor() },
    {
      name: 'detail', path: '/types?vendor=Example',
      do: async (p) => {
        await p.getByRole('link', { name: /Network card/ }).click();
        await p.locator('main h1', { hasText: 'Network card' }).waitFor();
      },
    },
  ],
  invoices: [
    { name: 'waiting', path: '/orders', do: (p) => p.getByRole('link', { name: /Network cards and cable/ }).waitFor() },
    { name: 'open', path: '/orders/invoices/31', do: (p) => p.getByRole('heading', { name: 'Likely' }).waitFor() },
    {
      name: 'pair', path: '/orders/invoices/31',
      do: async (p) => {
        await p.locator('.orders a').first().click();
        await p.getByRole('button', { name: 'Pair', exact: true }).waitFor();
      },
    },
    { name: 'new', path: '/orders/invoices/31/new', do: (p) => p.getByRole('heading', { name: 'Costs' }).waitFor() },
  ],
  orders: [
    { name: 'history', path: ({ purchase }) => `/orders/${purchase}`, do: (p) => p.getByRole('button', { name: 'Delete the order' }).scrollIntoViewIfNeeded() },
    {
      name: 'bins', path: '/orders',
      async do(page) {
        await page.getByRole('link', { name: /Example NC-2 network card/ }).click();
        await page.getByRole('button', { name: 'Receive', exact: true }).click();
        await page.getByRole('list', { name: 'Places' }).waitFor();
      },
    },
    { name: 'list', path: '/orders', do: (p) => p.getByRole('link', { name: /Example NC-2 network card/ }).waitFor() },
    {
      name: 'detail', path: '/orders',
      do: async (p) => {
        await p.getByRole('link', { name: /Example NC-2 network card/ }).click();
        await p.locator('main h1', { hasText: 'example-surplus' }).waitFor();
      },
    },
    {
      name: 'delivery', path: '/orders',
      async do(page) {
        await page.getByRole('link', { name: /Example NC-2 network card/ }).click();
        await page.getByRole('button', { name: 'Receive', exact: true }).click();
        await page.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Adapter pouch/ }).first().click();
        await page.getByLabel('Serial number or bin code', { exact: true }).fill('NC2-0004');
      },
    },
    {
      name: 'waiting', path: '/orders',
      async do(page) {
        await page.route('**/api/orders/*/flow', (route) => route.abort());
        await page.getByRole('link', { name: /Example NC-2 network card/ }).click();
        await page.getByRole('button', { name: 'Receive', exact: true }).click();
        await page.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Cable tote/ }).first().click();
        const serial = page.getByLabel('Serial number or bin code', { exact: true });
        await serial.fill('SAMPLE-1007');
        await serial.press('Enter');
        await page.getByText(/Still on this device/).waitFor();
        await page.getByRole('link', { name: /example-surplus/ }).click();
        await page.locator('main h1', { hasText: 'example-surplus' }).waitFor();
      },
    },
    {
      name: 'receive', path: '/orders',
      async do(page, { bin }) {
        await page.getByRole('link', { name: /Example NC-2 network card/ }).click();
        const path = await page.getByRole('link', { name: 'Receive with details' }).getAttribute('href');
        await page.goto(`${path}?in=${bin}`);
        await page.getByLabel('Serial number', { exact: true }).fill('NC2-0004');
        await page.getByRole('button', { name: 'Change', exact: true }).waitFor();
      },
    },
    {
      name: 'receipt', path: '/orders/new',
      async do(page) {
        await page.route('**/api/receipt-reading', (route) => route.fulfill({ json: receipt }));
        await page.locator('.label-photos input[type=file]:enabled').setInputFiles({
          name: 'receipt.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 invented'),
        });
        await page.getByRole('button', { name: /^Yes to all/ }).waitFor();
      },
    },
  ],
  labels: [{
    name: 'preview', path: ({ thing }) => `/labels?codes=${thing}`,
    async do(page) {
      await drawnLabel(page);
      await page.locator('canvas.label-preview').first().scrollIntoViewIfNeeded();
    },
  }],
  printing: [{
    name: 'level', path: ({ shelfLevel }) => `/labels?codes=${shelfLevel}`,
    async do(page) {
      await drawnLabel(page);
      await page.locator('canvas.label-preview').first().scrollIntoViewIfNeeded();
    },
  }, {
    name: 'held-pair', path: '/labels',
    async prepare(page) {
      await page.route('**/api/print', async (route) => {
        const overview = await (await route.fetch()).json();
        await route.fulfill({ json: { ...overview, jobs: [{
          id: 1, attempt: 1, length: 100, printerId: 1, state: 'failed', problem: PAIR_CHANGED,
          thing: { name: 'Electrical kit', code: 'bin-k7f3qx' }, consumable: { name: 'Fuses', code: 'itm-a7g4xe' },
        }] } });
      });
    },
    async do(page) {
      const reason = page.locator('.labels-sent').getByText(PAIR_CHANGED);
      await reason.waitFor();
      await reason.scrollIntoViewIfNeeded();
    },
  }, {
    name: 'custom', path: '/labels',
    async do(page) {
      await page.locator('.labels-head h1').waitFor();
      const custom = page.getByText('Custom', { exact: true });
      if (!await custom.count()) return;
      await custom.click();
      await page.getByLabel('Heading', { exact: true }).fill('Workshop');
      await page.getByLabel('Text', { exact: true }).fill('Return tools here');
      await page.getByPlaceholder('Link or text').fill('https://example.org/tools');
      await page.getByPlaceholder('Link or text').blur();
      await drawnLabel(page);
    },
  }, {
    name: 'reprint', path: '/labels',
    async prepare(page) {
      const printedAt = Date.now() - 600000;
      await page.route('**/api/print/recent', (route) => route.fulfill({ json: [
        { id: 3, length: 100, printedAt, thing: { name: 'USB cables', code: 'bin-k7f3qx' } },
        { id: 2, length: 30, printedAt, custom: { heading: 'Care', text: 'Glass' } },
        { id: 1, length: 30, printedAt, thing: { name: 'Desk lamp', code: 'itm-a7g4xe' }, removed: true },
      ] }));
    },
    async do(page) {
      await page.locator('.labels-head h1').waitFor();
      const reprint = page.getByText('Reprint', { exact: true });
      if (!await reprint.count()) return;
      await reprint.click();
      await page.locator('.reprint-row input').first().check();
    },
  }],
  printer: [{ name: 'setup', path: '/printer', do: (p) => p.getByRole('heading', { name: 'Printers', exact: true }).waitFor() }],
  scan: [
    { name: 'tag', path: '/scan', do: async (page, { thing }) => {
      await page.getByLabel('Code, name or serial').fill(`#${thing.slice(4)}`);
      await page.getByRole('button', { name: 'Find', exact: true }).click();
      await page.locator('.matches .asked, .title-line').first().waitFor();
    } },
    { name: 'ready', path: '/scan', do: (p) => p.getByRole('button', { name: 'Open camera' }).waitFor() },
    { name: 'match', path: '/scan', do: scan },
  ],
  search: [
    { name: 'racks', path: '/?q=kites', do: (page) => page.locator('.search-path').getByText('Tower').waitFor() },
    { name: 'count', path: ({ top }) => `/count/${top}`, do: (page) => page.getByRole('checkbox', { name: /Kites/ }).waitFor() },
    { name: 'selection', path: '/?q=wood', do: async (page) => {
      await page.getByRole('button', { name: 'Select items' }).click();
      await page.getByRole('button', { name: /^Select all/ }).click();
      await page.getByRole('button', { name: 'Clear selection' }).waitFor();
    } },
    { name: 'cards', path: '/?q=NC2', do: async (page, { card }) => {
      await page.route('**/api/picks', (route) => route.fulfill({ json: [
        { id: 1, name: 'Install', entries: [card], closedAt: null, gathered: 0, total: 1 },
      ] }));
      await page.getByRole('button', { name: 'Select items' }).click();
      await page.getByRole('button', { name: /^Select all/ }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Add to pick list' }).click();
      await dialog.getByText(/Already on this list/).waitFor();
    } },
    { name: 'closed-list', path: '/?q=wood', do: async (page) => {
      let closedAt: number | null = null;
      await page.route('**/api/picks', (route) => {
        if (route.request().method() === 'POST') {
          closedAt = Date.now();
          return route.fulfill({ status: 409, json: { error: 'This pick list is closed.' } });
        }
        return route.fulfill({ json: [
          { id: 1, name: 'Install', entries: [], closedAt, gathered: 0, total: 0 },
          { id: 2, name: 'Upstairs', entries: [], closedAt: null, gathered: 0, total: 0 },
        ] });
      });
      await page.locator('.rows-search > li', { hasText: 'Wood screws' }).getByRole('button', { name: 'Add to pick list' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('spinbutton').fill('4');
      await dialog.getByRole('button', { name: 'Add', exact: true }).click();
      await dialog.getByText('This pick list is closed.').waitFor();
    } },
    { name: 'results', path: '/?q=cable', do: (p) => p.getByRole('link', { name: /Ethernet cable/ }).waitFor() },
    { name: 'bin', path: '/?q=adapter', do: (p) => p.getByRole('link', { name: /^Asset HDMI adapter/ }).waitFor() },
    { name: 'drawer', path: '/?q=washers', do: (p) => p.getByRole('link', { name: /Brass washers/ }).waitFor() },
    { name: 'nested', path: '/?q=signal', do: (p) => p.getByRole('link', { name: /Signal coupler/ }).waitFor() },
    { name: 'parts', path: '/?q=circuit', do: (p) => p.getByRole('link', { name: /Circuit relay/ }).waitFor() },
    { name: 'typo', path: '/?q=adpater', do: (p) => p.getByRole('link', { name: /^Asset HDMI adapter/ }).waitFor() },
  ],
  history: [
    { name: 'activity', path: '/history', do: (p) => p.locator('.history').getByRole('link', { name: 'Oat bars' }).waitFor() },
    { name: 'more', path: '/history', do: async (p) => {
      await p.locator('.history').getByRole('link', { name: 'Oat bars' }).waitFor();
      const more = p.locator('.more > button');
      if (!await more.isVisible()) return;
      await more.click();
      await p.locator('.more-pages').waitFor();
      await p.mouse.move(24, 32);
      await p.mouse.wheel(0, 240);
    } },
    {
      name: 'pace', path: '/pace',
      prepare: async (page) => {
        const recent = [18, 27, 22, 39, 35, 25, 30, 36].map((perHour, i) => ({
          start: `2025-06-0${i + 1}T17:15:00Z`, end: `2025-06-0${i + 1}T18:15:00Z`,
          perHour, things: perHour, seconds: 3600, medianSeconds: Math.round(3000 / perHour), labelsPrinted: 12,
        }));
        const latest = recent.at(-1);
        await page.route('**/api/pace?*', (route) => route.fulfill({ json: {
          recent, latest, best: recent[3], active: true, daily: latest,
          all: { things: 232, seconds: 28800, perHour: 29, medianSeconds: 102, labelsPrinted: null },
        } }));
      },
      do: (p) => p.locator('.pace-best').waitFor(),
    },
  ],
  household: [
    { name: 'page', path: '/account/household', prepare: household, do: (p) => p.getByRole('heading', { name: 'People' }).waitFor() },
    { name: 'person', path: '/account/household', prepare: household, do: (p) => p.getByRole('button', { name: 'Manage friend' }).click() },
    { name: 'edit', path: '/account/household', prepare: household, do: (p) => p.getByRole('button', { name: 'Edit' }).click() },
    ...(['none', 'untested', 'tested', 'on', 'form', 'off'] as const).map((name): Step => ({
      name: `sign-in-${name}`, path: '/account/household',
      async prepare(page) {
        await household(page);
        await page.route('**/api/household/removed', (route) => route.fulfill({ json: [{ name: 'robin', at: 1 }] }));
        await page.route('**/api/household/sign-in', (route) => route.fulfill({ json: {
          provider: name === 'none' ? null : {
            name: 'Authentik', issuer: 'https://auth.example.org/application/o/inventory/', clientId: 'inventory', isOpen: true, group: 'inventory-members', writers: '',
            state: name === 'untested' || name === 'tested' ? name : 'on',
          },
          callback: 'https://inventory.example.com/auth/callback/home/1', page: 'https://inventory.example.com/auth/home/k7m2p9x4q8w3t6bz',
          onlyWay: 2, assistants: ['Workbench'], confirm: null,
        } satisfies HouseholdSignIn }));
      },
      async do(page) {
        const section = page.locator('section', { has: page.getByRole('heading', { name: 'Sign-in' }) });
        await section.evaluate((element) => element.scrollIntoView({ block: 'center' }));
        if (name !== 'form' && name !== 'off') return;
        await section.getByRole('button', { name: name === 'form' ? 'Edit' : 'Turn off' }).click();
        await page.locator('dialog[open]').waitFor();
      },
    })),
  ],
  member: [
    { name: 'home', path: '/', prepare: asMember, do: (p) => p.getByRole('link', { name: 'Count', exact: true }).first().waitFor({ timeout: 2000 }).catch(() => undefined) },
    { name: 'item', path: (data) => `/${data.drive}`, prepare: asMember, do: (p) => p.locator('.history').waitFor() },
    { name: 'supply', path: (data) => `/${data.nails}`, prepare: asMember, do: (p) => p.locator('.history').waitFor() },
    { name: 'place', path: (data) => `/${data.case}`, prepare: asMember, do: (p) => p.getByRole('heading', { name: 'Fuses' }).first().waitFor() },
    { name: 'writers-only', path: '/new', prepare: asMember, do: (p) => p.getByText('Only writers can do this.').waitFor({ timeout: 2000 }).catch(() => undefined) },
    { name: 'people', path: '/account/household', prepare: asMember, do: (p) => p.getByRole('heading', { name: 'People' }).waitFor() },
  ],
  lending: [
    ...(['choose', 'member', 'typed'] as const).map((name): Step => ({
      name, path: (data) => `/${data.drive}`, prepare: household,
      async do(page) {
        await page.getByRole('button', { name: 'Lend to a friend' }).click();
        const field = page.getByLabel('Lend to', { exact: true });
        await field.waitFor();
        if (name === 'typed') await field.fill('Alder');
        if (name === 'member') await page.getByRole('dialog').getByRole('button', { name: 'visitor' }).click({ timeout: 2000 }).catch(() => undefined);
      },
    })),
    { name: 'list', path: '/', async do(page, data) {
      const loaned = async (code: string, loan: object) => {
        const { thing } = await (await page.request.get(`/api/things/${code}`)).json() as ThingDetail;
        return { ...thing, loan: { id: 1, since: Date.now() - 86_400_000, lender: 1, home: null, root: { id: thing.id, code: thing.code, name: thing.name }, ...loan } };
      };
      const loans = [await loaned(data.drive, { borrower: 'Alder', due: '2027-02-01' }), await loaned(data.thing, { borrower: 'demo', member: 1 }), await loaned(data.ammo, { borrower: 'visitor', member: 3 })];
      await page.route('**/api/loans', (route) => route.fulfill({ json: loans }));
      await page.goto('/loans');
      await page.getByRole('heading', { name: 'Alder' }).waitFor();
    } },
  ],
  admin: [{ name: 'households', path: '/admin/households', do: (p) => p.getByRole('switch', { name: 'Premium for Home' }).waitFor() },
    { name: 'game', path: '/admin/ux-preview/game', do: (p) => p.getByRole('button', { name: 'Next level' }).waitFor() },
    { name: 'game-level', path: '/admin/ux-preview/game', do: async (p) => {
      await p.getByRole('button', { name: 'Next level' }).click();
      await p.getByText('Page of the cat').scrollIntoViewIfNeeded();
    } }],
};
