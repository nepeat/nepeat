import { FIRST, inHousehold } from '../src/server/households.js';
import { recordCount } from '../src/server/counts.js';
import type { Actor } from '../src/server/context.js';
import type { Database } from '../src/server/storage.js';
import { createOrder, receive } from '../src/server/orders.js';
import { createShelves, createThing, liquidateThing, listShelves, moveThing, pickThing } from '../src/server/things.js';
import { listUserIds } from '../src/server/users.js';
import { liquidateInput, shelvesInput, thingInput, type ShelvesInput, type ThingInput } from '../src/shared/inputs.js';
import { orderInput, receiveInput } from '../src/shared/orders.js';
import { isShelf } from '../src/shared/types.js';

const DAY = 24 * 60 * 60 * 1000;

export const seed = (db: Database) => inHousehold(FIRST, () => seedFirst(db));

async function seedFirst(db: Database): Promise<void> {
  if (await db.first('SELECT 1 FROM things')) return;
  const [userId] = await listUserIds(db);
  if (!userId) throw new Error('Create the first user before adding fake data');
  const daysAgo = (days: number): Actor => ({ db, userId, now: Date.now() - days * DAY });
  const add = (parent: string | null, input: ThingInput, days = 120) =>
    createThing(daysAgo(days), thingInput.parse({ ...input, parent }));
  const location = (parent: string | null, name: string, more: Partial<ThingInput> = {}) =>
    add(parent, { type: 'location', name, ...more });
  const fixed = (parent: string, name: string, more: Partial<ThingInput> = {}) =>
    add(parent, { type: 'bin', portable: false, name, ...more });
  const tote = (parent: string, name: string, more: Partial<ThingInput> = {}) =>
    add(parent, { type: 'bin', name, ...more });
  /** The IDs of the levels of each shelf, from the lowest up. */
  const shelves = async (input: ShelvesInput) => {
    const parts = await listShelves(db, await createShelves(daysAgo(90), shelvesInput.parse(input)), input.tiers);
    return parts.filter(isShelf).map(({ id }) => parts.filter(({ parent }) => parent === id).map(({ id }) => id).reverse());
  };
  const asset = (parent: string | null, name: string, more: Partial<ThingInput> = {}) =>
    add(parent, { type: 'asset', name, ...more }, 60);
  const supply = (parent: string, name: string, more: Partial<ThingInput> = {}) =>
    add(parent, { type: 'consumable', name, ...more }, 60);
  const count = (place: string, seen: string[], days: number) =>
    recordCount(daysAgo(days), place, { startedAt: Date.now() - days * DAY, seen });

  const house = await location(null, 'House');
  const basement = await location(house, 'Basement');
  const kitchen = await location(house, 'Kitchen');
  const garage = await location(house, 'Garage');
  const car = await location(null, 'Car', { portable: true, description: 'Usually in the driveway' });

  const rack = await fixed(basement, 'Storage rack');
  const top = await fixed(rack, 'Top shelf', { elevation: 'U30' });
  const middle = await fixed(rack, 'Middle shelf', { elevation: 'U20' });
  const low = await fixed(rack, 'Bottom shelf', { elevation: 'U5' });
  const [paint, camping] = await shelves({ name: 'Metal rack', parent: basement, tiers: 4, count: 2 });
  await shelves({ name: 'Wire shelf', parent: garage, tiers: 5, look: 'wire', portable: true });
  const pantry = await fixed(kitchen, 'Pantry shelf');
  const bench = await fixed(garage, 'Workbench drawer');

  const cables = await tote(middle, 'Cable tote', { description: 'Blue lid. HDMI, USB and ethernet' });
  const hardware = await tote(middle, 'Hardware tote', { description: 'Screws, anchors and hooks' });
  const winter = await tote(top, 'Winter gear');
  const pouch = await tote(cables, 'Adapter pouch');
  const roadside = await tote(car, 'Roadside tote', { description: 'Red tote behind the back seat' });

  const brushes = await tote(paint![1]!, 'Brushes and rollers');
  await fixed(paint![0]!, 'Paint cans');
  await tote(camping![3]!, 'Sleeping bags');
  await tote(camping![0]!, 'Tent');
  await asset(camping![3]!, 'Camping stove');
  const [tower] = await shelves({ name: 'Tower', parent: paint![3]!, tiers: 10, look: 'wire' });
  await tote(tower![9]!, 'Kites');
  await tote(tower![4]!, 'Model trains');
  await supply(brushes, 'Paint brushes', { quantity: 9 });
  await supply(paint![1]!, 'Masking tape', { quantity: 4 });

  const server = await asset(low, 'Rack server', {
    serialNumber: 'SRV-123456789',
    assetTag: 'HOME-0001',
    elevation: 'U5',
    purchaseDate: '2025-03-14',
    priceCents: 41900,
    seller: 'Example Surplus',
    description: '2U server for backups',
    holdsThings: true,
  });
  await asset(server, 'Hard drive 8 TB', { serialNumber: 'ZX8-000451', purchaseDate: '2025-04-02', priceCents: 12900 });
  await asset(server, 'Hard drive 8 TB', { serialNumber: 'ZX8-000452', purchaseDate: '2025-04-02', priceCents: 12900 });

  const hdmi = await asset(cables, 'HDMI cable, 2 m');
  const ethernet = await asset(cables, 'Ethernet cable, 10 m');
  await asset(pouch, 'USB-C to HDMI adapter', { serialNumber: 'UCH-77120' });
  const drill = await asset(bench, 'Cordless drill', {
    serialNumber: 'DR-5550192',
    assetTag: 'HOME-0002',
    purchaseDate: '2024-11-29',
    priceCents: 8999,
    seller: 'Example Hardware',
  });
  const multimeter = await asset(bench, 'Multimeter', { serialNumber: 'MM-20931' });
  const monitor = await asset(garage, 'Old monitor', { serialNumber: 'LCD-88341', description: '24 inch, works' });
  const lamp = await asset(garage, 'Desk lamp');
  await asset(winter, 'Snow boots');
  await asset(roadside, 'Jumper cables');
  await asset(car, 'Tire inflator', { serialNumber: 'TI-4410' });
  await asset(null, 'Label maker', { description: 'Put down somewhere, no idea where' });

  await supply(hardware, 'Wood screws, #8 x 1-1/4', { quantity: 140 });
  await supply(hardware, 'Drywall anchors', { level: 'low' });
  await supply(bench, 'Duct tape', { quantity: 2 });
  await supply(pantry, 'Cat food, salmon', { quantity: 18, barcode: '012345678905' });
  await supply(pantry, 'Paper towels', { level: 'out' });
  await supply(roadside, 'Road flares', { quantity: 3 });

  await count(cables, [hdmi, ethernet, pouch], 45);
  await count(cables, [hdmi, pouch], 20);
  await count(bench, [drill, multimeter], 30);
  await count(middle, [cables, hardware], 10);
  await moveThing(daysAgo(9), winter, { to: garage, moveStationary: false });
  await pickThing(daysAgo(3), drill, { inUse: true });
  await liquidateThing(daysAgo(6), monitor, liquidateInput.parse({ state: 'for_sale' }));
  await liquidateThing(daysAgo(5), lamp, liquidateInput.parse({ state: 'sold', priceCents: 1500 }));

  const order = await createOrder(
    daysAgo(12),
    orderInput.parse({
      seller: 'example-surplus',
      orderNumber: '00-12345-67890',
      purchaseDate: '2025-05-06',
      paymentDate: null,
      billingAddress: null,
      shippingAddress: 'Sam Sample\n1 Invented Street\nSampletown',
      currency: 'EUR',
      taxMinor: 12_000,
      shippingMinor: 9000,
      totalMinor: 141_000,
      fees: [],
      lines: [{ description: 'Example NC-2 network card', quantity: 15, unitMinor: null, lineMinor: 120_000, productId: null }],
    }),
  );
  const product = { vendor: 'Example', name: 'Network card', model: 'NC-2', partNumbers: ['0ABCDE'] };
  for (const serialNumber of ['NC2-0001', 'NC2-0002', 'NC2-0003']) {
    const unit = receiveInput.parse({ as: 'asset', name: 'Network card', parent: low, serialNumber, product });
    await receive(daysAgo(4), order.id, order.lines[0]!.id, unit);
  }
}
