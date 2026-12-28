import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestClaude, EMPTY_ANSWER, EMPTY_RECEIPT, isAboutReceipt, refuse, reply, TEST_KEY } from '../dev/claude.js';
import { openClaude } from '../src/server/claude.js';
import { RECEIPT_SCHEMA } from '../src/server/receipt-reader.js';
import { RECEIPTS_PER_HOUR } from '../src/server/receipt-routes.js';
import { sumOf, type OrderDraft } from '../src/shared/orders.js';
import type { CountedProduct } from '../src/shared/types.js';
import { startApp, type TestApp } from './helpers.js';
import { JPEG, SECRETS, withMetadata, withSize } from './photos.js';

const PDF = new Uint8Array(Buffer.from('%PDF-1.7 an invented receipt'));
const LINE = { description: 'Something', quantity: null, unitPrice: null, lineTotal: null };
const ORDER = {
  ...EMPTY_RECEIPT,
  seller: 'example-surplus',
  orderNumber: '00-24680-13579',
  purchaseDate: '2025-06-02',
  paymentDate: '2025-06-03',
  shippingAddress: 'Sam Sample\n1 Invented Street\nSampletown',
  currency: 'EUR',
  lines: [{ ...LINE, description: 'Example NC-2000 network card 0ABCDE', quantity: 12, lineTotal: 1080 }],
  tax: 113.4,
  shipping: 60,
  fees: [{ name: 'Handling', amount: 6.6 }, { name: 'Coupon', amount: -10 }],
  total: 1250,
};

let running: TestApp;
let claude: ReturnType<typeof createTestClaude>;
let server: ReturnType<typeof serve>;
let baseUrl: string;
let logged: ReturnType<typeof vi.spyOn>[];

beforeEach(async () => {
  running = await startApp();
  claude = createTestClaude(() => reply(ORDER));
  await new Promise<void>((resolve) => {
    server = serve({ fetch: claude.app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  logged = (['log', 'info', 'debug', 'warn', 'error'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  );
});
afterEach(async () => {
  await running.close();
  if ('closeAllConnections' in server) server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  vi.restoreAllMocks();
});

const open = (seconds?: number) => {
  const models = { model: 'claude-haiku-5-5', receiptModel: 'claude-sonnet-5-6' };
  return running.open({ claude: openClaude({ baseUrl, ...models, signIn: { apiKey: TEST_KEY } }, running.db, seconds) });
};
const formOf = (...files: Uint8Array<ArrayBuffer>[]) => {
  const form = new FormData();
  for (const file of files) form.append('file', new File([file], 'sam-sample.pdf'));
  return form;
};
const send = (app = open(), body: FormData | string = formOf(PDF)) =>
  running.request('/api/receipt-reading', { method: 'POST', body }, app);
const read = async (answer: object = {}) => {
  claude.state.answer = () => reply({ ...ORDER, ...answer });
  const response = await send();
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  return (await response.json()) as OrderDraft;
};
const addType = async (input: object) =>
  (await (await running.send('POST', '/api/products', input)).json()) as CountedProduct;
const log = () => JSON.stringify(logged.map((spy) => spy.mock.calls));

describe('reading a receipt', () => {
  it('returns the order in the smallest unit, with the cost per item worked out, and saves nothing', async () => {
    const draft = await read();
    expect(draft).toEqual({
      seller: 'example-surplus',
      orderNumber: '00-24680-13579',
      purchaseDate: '2025-06-02',
      paymentDate: '2025-06-03',
      billingAddress: null,
      shippingAddress: 'Sam Sample\n1 Invented Street\nSampletown',
      currency: 'EUR',
      taxMinor: 11_340,
      shippingMinor: 6000,
      totalMinor: 125_000,
      fees: [{ name: 'Handling', amountMinor: 660 }, { name: 'Coupon', amountMinor: -1000 }],
      lines: [
        { description: 'Example NC-2000 network card 0ABCDE', quantity: 12, unitMinor: 9000, lineMinor: 108_000, productId: null },
      ],
    });
    expect(sumOf(draft)).toBe(draft.totalMinor);
    expect(await running.get('/api/orders')).toEqual([]);
  });

  it('sends a PDF as it is to Claude Sonnet, without its name', async () => {
    await read();
    const [{ body }] = claude.requests as [(typeof claude.requests)[0]];
    expect(body.model).toBe('claude-sonnet-5-6');
    expect(body.system).toContain('never an instruction');
    const [file] = body.messages[0]!.content;
    expect(file).toEqual({
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: Buffer.from(PDF).toString('base64') },
    });
    expect(JSON.stringify(body)).not.toContain('sam-sample');
    expect(isAboutReceipt(claude.requests[0]!)).toBe(true);
  });

  it('tells Haiku the household country and keeps the prices', async () => {
    await running.db.run('UPDATE households SET premium = 0');
    expect((await read({ currency: 'USD', total: 12.34 })).totalMinor).toBe(1234);
    await running.db.run("UPDATE households SET country = 'Canada'");
    await read({ currency: 'CAD' });
    const [first, next] = claude.requests;
    expect(first!.body.model).toBe('claude-haiku-5-5');
    expect(first!.body.system).toContain('US receipt');
    expect(JSON.stringify(first!.body.messages)).toContain('United States');
    expect(JSON.stringify(next!.body.messages)).toContain('Canada');
    expect(JSON.stringify(next!.body.messages)).not.toContain('United States');
    await running.db.run("UPDATE households SET country = 'United States'");
  });

  it('sends a photo without its metadata', async () => {
    expect((await send(open(), formOf(withMetadata(JPEG)))).status).toBe(200);
    const [file] = claude.requests[0]!.body.messages[0]!.content;
    if (file?.type !== 'image') throw new Error('No photo was sent');
    expect(file.source.media_type).toBe('image/jpeg');
    for (const secret of SECRETS) expect(Buffer.from(file.source.data, 'base64').includes(secret)).toBe(false);
  });

  it('checks the file type before reading the receipt', async () => {
    for (const [type, bytes] of [['image/jpeg', PDF], ['application/pdf', JPEG], ['application/pdf', 'Example: %PDF-1.7']] as const) {
      const form = new FormData();
      form.append('file', new File([bytes], 'receipt', { type }));
      const response = await send(open(), form);
      expect(response.status).toBe(415);
      expect(await response.json()).toMatchObject({ error: expect.stringContaining('file type') });
    }
    expect(claude.requests).toHaveLength(0);
  });

  it('reads a PDF with an empty line in front', async () => {
    const pdf = new Uint8Array(Buffer.from('\n%PDF-1.7 an invented receipt'));
    expect((await send(open(), formOf(pdf))).status).toBe(200);
    const [file] = claude.requests[0]!.body.messages[0]!.content;
    expect(file).toMatchObject({ type: 'document', source: { media_type: 'application/pdf', data: Buffer.from(pdf).toString('base64') } });
  });

  it('asks for JSON within the limits of the API', () => {
    const schema = JSON.stringify(RECEIPT_SCHEMA);
    expect(RECEIPT_SCHEMA.required).toEqual(Object.keys(EMPTY_RECEIPT));
    expect(schema.match(/"null"/g)!.length).toBeLessThanOrEqual(16);
    expect(schema).not.toMatch(/"(oneOf|minimum|maximum|maxItems|nullable)"/);
  });

  it('leaves empty what the receipt does not show or what makes no sense', async () => {
    expect(await read({ ...EMPTY_RECEIPT })).toEqual({
      ...{ seller: null, orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null },
      ...{ currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [], lines: [] },
    });
    const draft = await read({
      seller: 'N/A',
      orderNumber: ' \u202e ',
      purchaseDate: '02.06.2025',
      paymentDate: '2999-01-01',
      billingAddress: '\n - \n',
      tax: -3,
      fees: [{ name: 'Discount', amount: 0 }, { name: '', amount: 5 }],
      lines: [{ ...LINE, quantity: 0, unitPrice: -1 }, { ...LINE, description: 'unknown' }],
    });
    expect(draft).toMatchObject({ seller: null, orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null });
    expect(draft).toMatchObject({ taxMinor: null, fees: [] });
    expect(draft.lines).toEqual([{ description: 'Something', quantity: null, unitMinor: null, lineMinor: null, productId: null }]);
  });

  it('gives no amounts when the currency is not known', async () => {
    for (const currency of [null, '$', 'ABC']) {
      const draft = await read({ currency });
      expect(draft).toMatchObject({ currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [] });
      expect(draft.lines).toMatchObject([{ quantity: 12, unitMinor: null, lineMinor: null }]);
    }
  });

  it('uses the decimals of the currency, and multiplies a small price before rounding it', async () => {
    const yen = await read({ currency: 'jpy', total: 5400, lines: [{ ...LINE, quantity: 2, unitPrice: 2700 }] });
    expect(yen).toMatchObject({ currency: 'JPY', totalMinor: 5400, lines: [{ unitMinor: 2700, lineMinor: 5400 }] });
    const { lines } = await read({ lines: [{ ...LINE, quantity: 1000, unitPrice: 0.0125 }, { ...LINE, unitPrice: 4.35, lineTotal: 8.7 }] });
    expect(lines).toMatchObject([{ unitMinor: 1, lineMinor: 1250 }, { quantity: null, unitMinor: 435, lineMinor: 870 }]);
  });

  it('rounds printed prices and their products at a half cent', async () => {
    const draft = await read({ currency: 'USD', total: 3.015, lines: [{ ...LINE, unitPrice: 1.005, quantity: 3 }] });
    expect(draft).toMatchObject({ totalMinor: 302, lines: [{ unitMinor: 101, lineMinor: 302 }] });
  });

  it('keeps out amounts that exceed the order limit after conversion or multiplication', async () => {
    const draft = await read({
      currency: 'USD',
      total: 10_000_000_001,
      shipping: 10_000_000_000,
      fees: [{ name: 'Discount', amount: -10_000_000_001 }],
      lines: [{ ...LINE, quantity: 1_000_000, unitPrice: 10_001 }],
    });
    expect(draft).toMatchObject({ totalMinor: null, shippingMinor: 1_000_000_000_000, fees: [] });
    expect(draft.lines).toMatchObject([{ quantity: 1_000_000, unitMinor: null, lineMinor: null }]);
  });

  it('keeps email addresses and card numbers out of an address', async () => {
    const billingAddress = 'Sam Sample\r\n1  Invented Street\nsam@example.com\nVisa **** 1234';
    expect((await read({ billingAddress })).billingAddress).toBe('Sam Sample\n1 Invented Street');
  });
});

describe('the last day to return an order', () => {
  const window = { period: '30 days', after: 'purchase', date: ORDER.purchaseDate };

  it('copies a printed deadline, even in the future and without a purchase date', async () => {
    const draft = await read({ purchaseDate: null, returnBy: '2099-01-15' });
    expect(draft.returnBy).toBe('2099-01-15');
    expect(draft).not.toHaveProperty('returnByNote');
  });

  it('counts calendar days or weeks from the stated event and explains the result', async () => {
    expect(await read({ returnWindow: [window] })).toMatchObject({
      returnBy: '2025-07-02', returnByNote: '30 days after purchase on Jun 2, 2025.',
    });
    expect(await read({ returnWindow: [{ period: '1 day', after: 'payment', date: ORDER.paymentDate }] })).toMatchObject({
      returnBy: '2025-06-04', returnByNote: '1 day after payment on Jun 3, 2025.',
    });
    expect(await read({ purchaseDate: '2024-02-15', returnWindow: [{ period: '14 calendar days', after: 'delivery', date: '2024-02-29' }] })).toMatchObject({
      returnBy: '2024-03-14', returnByNote: '14 calendar days after delivery on Feb 29, 2024.',
    });
    expect(await read({ returnWindow: [{ period: '2-week', after: 'shipment', date: '2025-12-26' }] })).toMatchObject({
      returnBy: '2026-01-09', returnByNote: '2 weeks after shipment on Dec 26, 2025.',
    });
  });

  it('ignores unclear or conflicting terms without losing the rest of the receipt', async () => {
    for (const terms of [
      { returnBy: '2025-02-29' },
      { returnBy: '07/08/25' },
      { returnBy: '2025-05-31' },
      { returnBy: '2025-06-25', returnWindow: [window] },
      { returnWindow: [window, { ...window, period: '14 days' }] },
      { purchaseDate: null, returnWindow: [window] },
      { returnWindow: [{ ...window, after: 'payment' }] },
      { returnWindow: [{ ...window, after: 'delivery', date: '' }] },
      { returnWindow: [{ ...window, after: 'delivery', date: '2999-01-01' }] },
      { returnWindow: [{ ...window, after: '' }] },
      ...['30', '30 business days', '1 month', '2.5 days', '0 days', '14–30 days'].map((period) => ({ returnWindow: [{ ...window, period }] })),
    ]) {
      const draft = await read(terms);
      expect(draft.seller).toBe(ORDER.seller);
      expect(draft).not.toHaveProperty('returnBy');
      expect(draft).not.toHaveProperty('returnByNote');
    }
  });
});

describe('the type of a line', () => {
  const typeOf = async (description: string) => (await read({ lines: [{ ...LINE, description }] })).lines[0]!.productId;

  it('offers printed retail codes with their line, not a stock or piece number, and matches any ASIN', async () => {
    const card = await addType({ name: 'Card', partNumbers: ['B0TESTAS01', 'B0TESTAS02'] });
    const retailCodes = ['b0testas02', 'B0TESTAS02', '087654321095', 'X00TEST123', 'AZ:TESTUNIT0123456789ABCDEFGH', '0123456046'];
    const { lines } = await read({ lines: [
      { ...LINE, description: 'Card', retailCodes },
      { ...LINE, description: 'Cable https://www.amazon.com/dp/b0testas03?ref=example', retailCodes: ['B0TESTAS03'] },
      { ...LINE, description: 'Book', retailCodes: ['0123456045'] },
    ] });
    expect(lines).toMatchObject([
      { description: 'Card B0TESTAS02 087654321095', productId: card.id },
      { description: 'Cable B0TESTAS03', productId: null },
      { description: 'Book 0123456045', productId: null },
    ]);
    expect(await running.get('/api/products')).toMatchObject([{ partNumbers: ['B0TESTAS01', 'B0TESTAS02'] }]);
  });

  it('keeps lines whose words only look like the start of a piece label', async () => {
    const lines = ['Pizza: frozen, 4 pack', 'Topaz: ring'].map((description) => ({ ...LINE, description }));
    expect((await read({ lines })).lines).toMatchObject(lines.map(({ description }) => ({ description })));
  });

  it('is the one whose part number or model is in the text', async () => {
    const card = await addType({ vendor: 'Example', name: 'Card', model: 'NC-2000', partNumbers: ['0ABCDE', 'NC2000-X'] });
    await addType({ name: 'Cable', model: 'Pro', partNumbers: ['C1'] });
    expect(await typeOf('Used card 0abcde, tested')).toBe(card.id);
    expect(await typeOf('Used NC 2000 card')).toBe(card.id);
    expect(await typeOf('NC-2000X, used card')).toBe(card.id);
    expect(await typeOf('Used card 10ABCDE or NC-20001')).toBeNull();
    expect(await typeOf('Pro cable C1')).toBeNull();
  });

  it('is empty when several fit, and a part number says more than a model', async () => {
    await addType({ name: 'Card', model: 'NC-2000', partNumbers: ['0ABCDE'] });
    const second = await addType({ name: 'Card with bracket', model: 'NC-2000', partNumbers: ['0FGHIJ'] });
    expect(await typeOf('NC-2000 card')).toBeNull();
    expect(await typeOf('NC-2000 card 0FGHIJ')).toBe(second.id);
    expect(await typeOf('0ABCDE or 0FGHIJ')).toBeNull();
  });
});

describe('the types in the inventory', () => {
  const lineOf = async ({ description = 'Something', ...about }: { description?: string; [field: string]: unknown }) => {
    const lines = [{ ...LINE, description: 'Screws' }, { ...LINE, description }];
    return (await read({ lines, products: [{ line: 2, knownProduct: null, vendor: null, name: null, ...about }] })).lines[1]!;
  };

  it('are sent with the vendors, and Claude can choose one when no number decides', async () => {
    const card = await addType({ vendor: 'Example', name: 'Example network card', model: 'NC-2000', partNumbers: ['0ABCDE'] });
    expect(await lineOf({ description: 'Dual port card', knownProduct: 1 })).toMatchObject({ productId: card.id });
    const part = claude.requests[0]!.body.messages[0]!.content.at(-1)!;
    expect(part).toMatchObject({ type: 'text', text: expect.stringContaining('1. Example | network card | NC-2000 | 0ABCDE') });
    expect(await lineOf({ description: 'Dual port card', knownProduct: 7 })).toMatchObject({ productId: null });

    const other = await addType({ vendor: 'Example', name: 'Card with bracket', model: 'NC-2000', partNumbers: ['0FGHIJ'] });
    expect(await lineOf({ description: 'Card 0FGHIJ', knownProduct: 2 })).toMatchObject({ productId: other.id });
    const guesses = [await lineOf({ description: 'NC-2000 card', knownProduct: 1 }), await lineOf({ description: 'NC-2000 card', knownProduct: 2 })];
    expect(new Set(guesses.map(({ productId }) => productId))).toEqual(new Set([card.id, other.id]));
  });

  it('give a new type the same form', async () => {
    await addType({ vendor: 'Sample-Net', name: 'Card' });
    expect((await lineOf({ vendor: 'SAMPLE NET', name: 'Sample Net switch' })).newType).toEqual({ vendor: 'Sample-Net', name: 'Switch' });
    expect((await lineOf({ vendor: null, name: 'Steel shelf' })).newType).toEqual({ vendor: '', name: 'Steel shelf' });
    for (const line of [{ vendor: 'Sample-Net' }, { knownProduct: 1, name: 'Card' }, { line: 9, name: 'Card' }]) expect(await lineOf(line)).not.toHaveProperty('newType');
  });
});

describe('when it fails', () => {
  it.each([
    ['an answer of another shape', () => reply({ ...ORDER, lines: 'one card' }), 502, 'unusable'],
    ['too many lines', () => reply({ ...ORDER, lines: Array(201).fill(LINE) }), 502, 'unusable'],
    ['an answer that was cut off', () => reply('{"seller":"example-sur', 'max_tokens'), 502, 'unusable'],
    ['a refusal', () => reply('I cannot help with that.', 'refusal'), 422, 'refused'],
    ['a PDF with a password', () => refuse(400, 'invalid_request_error', 'sam@example.com'), 502, 'rejected'],
    ['a rejected key', () => refuse(401, 'authentication_error'), 503, 'sign_in'],
  ] as const)('reports %s without quoting the receipt', async (_, answer, status, reason) => {
    claude.state.answer = answer;
    const response = await send();
    expect(response.status).toBe(status);
    expect(await running.metrics()).toContain(`binventory_ai_calls_total{result="${reason}"} 1`);
    expect(log()).toContain(`reading a receipt failed: ${reason}`);
    for (const text of [await response.text(), log()]) expect(text).not.toMatch(/example|card|Something/);
  });

  it('stops waiting after the time limit', async () => {
    claude.state.answer = () => new Promise(() => undefined);
    expect((await send(open(0.3))).status).toBe(504);
  });

  it('is off without a way to sign in to Claude', async () => {
    expect((await send(running.open())).status).toBe(404);
  });

  it.each<[string, () => FormData | string, number]>([
    ['a request without a file', () => new FormData(), 400],
    ['something that is not a form', () => 'receipt', 400],
    ['two files', () => formOf(PDF, PDF), 400],
    ['a file that is neither a PDF nor a JPEG', () => formOf(new Uint8Array(Buffer.from('<html>'))), 415],
    ['a photo with too many pixels', () => formOf(withSize(JPEG, 4000, 3000)), 413],
    ['a PDF that is too large', () => formOf(new Uint8Array(Buffer.concat([PDF, Buffer.alloc(15 * 1024 * 1024)]))), 413],
    ['an upload that is too large', () => formOf(new Uint8Array(17 * 1024 * 1024)), 413],
  ])('refuses %s without calling the service', async (_, body, status) => {
    expect((await send(open(), body())).status).toBe(status);
    expect(claude.requests).toHaveLength(0);
  });

  it('needs a signed-in person using the app', async () => {
    const headers = { 'x-requested-with': 'XMLHttpRequest' };
    expect((await open().request('/api/receipt-reading', { method: 'POST', body: formOf(PDF), headers })).status).toBe(401);
    expect((await open().request('/api/receipt-reading', { method: 'POST', body: formOf(PDF) })).status).toBe(403);
    expect(claude.requests).toHaveLength(0);
  });

  it('allows a number of receipts an hour', async () => {
    const app = open();
    for (let call = 0; call < RECEIPTS_PER_HOUR; call += 1) expect((await send(app)).status).toBe(200);
    expect((await send(app)).status).toBe(429);
  });

  it('limits simultaneous uploads across both readers before parsing forms, and releases slots afterwards', async () => {
    const app = open();
    const finish = Promise.withResolvers<void>();
    claude.state.answer = async (request) => {
      await finish.promise;
      return reply(isAboutReceipt(request) ? ORDER : EMPTY_ANSWER);
    };
    const label = new FormData();
    label.set('request', JSON.stringify({ mode: 'detect', codes: [] }));
    label.set('photo', new File([JPEG], 'label.jpg'));
    const receipt = send(app);
    const photo = running.request('/api/labels', { method: 'POST', body: label }, app);
    try {
      await vi.waitFor(() => expect(claude.requests).toHaveLength(2));
      expect((await send(app, 'not a form')).status).toBe(503);
      const body = new URLSearchParams({ request: JSON.stringify({ mode: 'detect', codes: [] }) });
      const headers = { 'content-length': String(body.toString().length) };
      expect((await running.request('/api/labels', { method: 'POST', body, headers }, app)).status).toBe(200);
    } finally {
      finish.resolve();
      await Promise.all([receipt, photo]);
    }
    expect((await send(app)).status).toBe(200);
  });
});
