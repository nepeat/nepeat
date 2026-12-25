import { recordCount } from '../src/server/counts.js';
import type { Actor } from '../src/server/context.js';
import type { Database } from '../src/server/storage.js';
import { createThing, liquidateThing, moveThing, pickThing } from '../src/server/things.js';
import { listUserIds } from '../src/server/users.js';
import { liquidateInput, thingInput, type ThingInput } from '../src/shared/inputs.js';

const DAY = 24 * 60 * 60 * 1000;

export function seed(db: Database): void {
  if (db.first('SELECT 1 FROM things')) return;
  const [userId] = listUserIds(db);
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

  const house = location(null, 'House');
  const basement = location(house, 'Basement');
  const kitchen = location(house, 'Kitchen');
  const garage = location(house, 'Garage');
  const car = location(null, 'Car', { portable: true, description: 'Usually in the driveway' });

  const rack = fixed(basement, 'Storage rack');
  const top = fixed(rack, 'Top shelf', { elevation: 'U30' });
  const middle = fixed(rack, 'Middle shelf', { elevation: 'U20' });
  const low = fixed(rack, 'Bottom shelf', { elevation: 'U5' });
  const pantry = fixed(kitchen, 'Pantry shelf');
  const bench = fixed(garage, 'Workbench drawer');

  const cables = tote(middle, 'Cable tote', { description: 'Blue lid. HDMI, USB and ethernet' });
  const hardware = tote(middle, 'Hardware tote', { description: 'Screws, anchors and hooks' });
  const winter = tote(top, 'Winter gear');
  const pouch = tote(cables, 'Adapter pouch');
  const roadside = tote(car, 'Roadside tote', { description: 'Red tote behind the back seat' });

  const server = asset(low, 'Rack server', {
    serialNumber: 'SRV-123456789',
    assetTag: 'HOME-0001',
    elevation: 'U5',
    purchaseDate: '2025-03-14',
    priceCents: 41900,
    seller: 'Example Surplus',
    description: '2U server for backups',
  });
  asset(server, 'Hard drive 8 TB', { serialNumber: 'ZX8-000451', purchaseDate: '2025-04-02', priceCents: 12900 });
  asset(server, 'Hard drive 8 TB', { serialNumber: 'ZX8-000452', purchaseDate: '2025-04-02', priceCents: 12900 });

  const hdmi = asset(cables, 'HDMI cable, 2 m');
  const ethernet = asset(cables, 'Ethernet cable, 10 m');
  asset(pouch, 'USB-C to HDMI adapter', { serialNumber: 'UCH-77120' });
  const drill = asset(bench, 'Cordless drill', {
    serialNumber: 'DR-5550192',
    assetTag: 'HOME-0002',
    purchaseDate: '2024-11-29',
    priceCents: 8999,
    seller: 'Example Hardware',
  });
  const multimeter = asset(bench, 'Multimeter', { serialNumber: 'MM-20931' });
  const monitor = asset(garage, 'Old monitor', { serialNumber: 'LCD-88341', description: '24 inch, works' });
  const lamp = asset(garage, 'Desk lamp');
  asset(winter, 'Snow boots');
  asset(roadside, 'Jumper cables');
  asset(car, 'Tire inflator', { serialNumber: 'TI-4410' });
  asset(null, 'Label maker', { description: 'Put down somewhere, no idea where' });

  supply(hardware, 'Wood screws, #8 x 1-1/4', { quantity: 140 });
  supply(hardware, 'Drywall anchors', { level: 'low' });
  supply(bench, 'Duct tape', { quantity: 2 });
  supply(pantry, 'Cat food, salmon', { quantity: 18, barcode: '012345678905' });
  supply(pantry, 'Paper towels', { level: 'out' });
  supply(roadside, 'Road flares', { quantity: 3 });

  count(cables, [hdmi, ethernet, pouch], 45);
  count(cables, [hdmi, pouch], 20);
  count(bench, [drill, multimeter], 30);
  count(middle, [cables, hardware], 10);
  moveThing(daysAgo(9), winter, { to: garage, moveStationary: false });
  pickThing(daysAgo(3), drill, { inUse: true });
  liquidateThing(daysAgo(6), monitor, liquidateInput.parse({ state: 'for_sale' }));
  liquidateThing(daysAgo(5), lamp, liquidateInput.parse({ state: 'sold', priceCents: 1500 }));
}
