import { field, type Card } from './reader-card.js';

const BASE38 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-.';

export function matter(text: string): Card | undefined {
  const body = text.slice(3);
  if (!text.startsWith('MT:') || body.length < 19) return;
  const bytes: number[] = [];
  for (let at = 0; at < 19; at += 5) {
    const chunk = body.slice(at, Math.min(at + 5, 19));
    let value = 0;
    for (const char of [...chunk].reverse()) {
      const digit = BASE38.indexOf(char);
      if (digit < 0) return;
      value = value * 38 + digit;
    }
    for (let i = 0; i < (chunk.length === 5 ? 3 : 2); i++) bytes.push(value >> 8 * i & 0xff);
  }
  let bits = bytes.reduceRight((all, byte) => all << 8n | BigInt(byte), 0n);
  const take = (size: number) => {
    const value = Number(bits & (1n << BigInt(size)) - 1n);
    bits >>= BigInt(size);
    return value;
  };
  const [version, vendor, product, flow, discovery, discriminator, passcode] = [3, 16, 16, 2, 8, 12, 27].map(take) as [number, number, number, number, number, number, number];
  const ways = ['Soft-AP', 'Bluetooth', 'On network'].filter((_, bit) => discovery & 1 << bit);
  return {
    title: 'Matter setup code',
    secret: true,
    fields: [
      field('Passcode', String(passcode).padStart(8, '0'), { secret: true }),
      field('Discriminator', String(discriminator)),
      field('Vendor ID', `0x${vendor.toString(16).padStart(4, '0')}`),
      field('Product ID', `0x${product.toString(16).padStart(4, '0')}`),
      field('Discovery', ways.join(', ') || 'None'),
      field('Flow', ['Standard', 'User intent', 'Custom'][flow] ?? String(flow)),
      field('Version', String(version)),
    ],
  };
}

const CATEGORIES: Record<number, string> = {
  1: 'Other', 2: 'Bridge', 3: 'Fan', 4: 'Garage door opener', 5: 'Light', 6: 'Lock', 7: 'Outlet', 8: 'Switch', 9: 'Thermostat', 10: 'Sensor',
  11: 'Security system', 12: 'Door', 13: 'Window', 14: 'Window covering', 15: 'Programmable switch', 17: 'Camera', 18: 'Video doorbell',
  19: 'Air purifier', 20: 'Heater', 21: 'Air conditioner', 22: 'Humidifier', 23: 'Dehumidifier', 28: 'Sprinkler', 29: 'Faucet', 30: 'Shower system', 31: 'Television',
};

export function homekit(text: string): Card | undefined {
  const match = /^X-HM:\/\/([0-9A-Z]{9})([0-9A-Z]{4})?$/.exec(text);
  if (!match) return;
  const payload = parseInt(match[1]!, 36);
  const code = String(payload % 2 ** 27).padStart(8, '0');
  const flags = Math.floor(payload / 2 ** 27) % 16;
  const category = Math.floor(payload / 2 ** 31) % 256;
  const ways = ['NFC', 'IP', 'Bluetooth'].filter((_, bit) => flags & 1 << bit);
  return {
    title: 'HomeKit setup code',
    secret: true,
    fields: [
      field('Setup code', `${code.slice(0, 3)}-${code.slice(3, 5)}-${code.slice(5)}`, { secret: true }),
      field('Category', CATEGORIES[category] ?? String(category)),
      field('Pairing over', ways.join(', ') || 'None'),
      ...match[2] ? [field('Setup ID', match[2])] : [],
    ],
  };
}
