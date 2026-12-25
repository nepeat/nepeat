import { recordCount } from '../src/server/counts.js';
import type { Actor } from '../src/server/context.js';
import type { Database } from '../src/server/storage.js';
import { createThing, liquidateThing, moveThing, pickThing } from '../src/server/things.js';
import { listUserIds } from '../src/server/users.js';
import { liquidateInput, thingInput, type ThingInput } from '../src/shared/inputs.js';

const DAY = 24 * 60 * 60 * 1000;

export async function seed(db: Database): Promise<void> {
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
  const pantry = await fixed(kitchen, 'Pantry shelf');
  const bench = await fixed(garage, 'Workbench drawer');

  const cables = await tote(middle, 'Cable tote', { description: 'Blue lid. HDMI, USB and ethernet' });
  const hardware = await tote(middle, 'Hardware tote', { description: 'Screws, anchors and hooks' });
  const winter = await tote(top, 'Winter gear');
  const pouch = await tote(cables, 'Adapter pouch');
  const roadside = await tote(car, 'Roadside tote', { description: 'Red tote behind the back seat' });

  const server = await asset(low, 'Rack server', {
    serialNumber: 'SRV-123456789',
    assetTag: 'HOME-0001',
    elevation: 'U5',
    purchaseDate: '2025-03-14',
    priceCents: 41900,
    seller: 'Example Surplus',
    description: '2U server for backups',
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
}
