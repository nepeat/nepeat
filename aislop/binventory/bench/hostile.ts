import type { BarcodeSymbol } from 'zxing-wasm/writer';
import { random, CLEAR, render, outlineOf, type Label, type Placed } from './scene.js';

export const FORMATS = ['QRCode', 'Aztec', 'DataMatrix'] as const;
export const CONDITIONS = [
  'etched', 'dark', 'shadow', 'inverted', 'glare', 'scratched', 'corner', 'dirt', 'dotted',
  'defocus', 'motion', 'tiny', 'bent', 'wrinkled',
  'etched + bent', 'dark + inverted', 'etched + shadow', 'tiny + shadow', 'motion + dark',
  'bent + glare', 'dotted + shadow', 'scratched + dark', 'defocus + inverted', 'wrinkled + dirt',
];

export async function hostile(format: typeof FORMATS[number], condition: string, seed: number, frame = 0) {
  const next = random(seed);
  const has = (name: string) => condition.includes(name);
  const width = 640;
  const height = 480;
  const label: Label = { format, text: `BOX-${seed}-A${Math.floor(next() * 1000)}` };
  const pose = {
    x: (next() - 0.5) * 140 + frame * 2, y: (next() - 0.5) * 100 - frame,
    rotation: (next() - 0.5) * 50, tilt: next() * 20, tiltAxis: next() * 180,
    pixelsPerModule: (has('tiny') ? 2 : 5) * (0.92 + next() * 0.16),
  };
  const placed: Placed = { pose, label };
  const conditions = { ...CLEAR };
  if (has('dark')) Object.assign(conditions, { black: 14, white: 42, noise: 7 });
  if (has('etched')) Object.assign(conditions, { black: 191, white: 211, noise: 3 });
  if (has('defocus')) conditions.blur = 2.5;
  if (has('motion')) conditions.motion = 7;
  if (has('inverted')) [conditions.black, conditions.white] = [conditions.white, conditions.black];
  const picture = await render({ width, height, seed: seed + frame, conditions, placed: [placed] });
  const original = picture.data.slice();
  const [a, b] = await outlineOf(placed, width, height);
  const side = Math.hypot(b![0] - a![0], b![1] - a![1]);
  const angle = pose.rotation * Math.PI / 180;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dot = pose.pixelsPerModule;
  const left = width / 2 + pose.x;
  const top = height / 2 + pose.y;
  const spot = (next() - 0.5) * 0.6;
  const faults = condition.split(' + ');
  for (let y = Math.floor(top - side); y < top + side; y++) {
    for (let x = Math.floor(left - side); x < left + side; x++) {
      const u = ((x - left) * c + (y - top) * s) / side;
      const v = ((y - top) * c - (x - left) * s) / side;
      let value = original[(y * width + x) * 4]!;
      for (const fault of faults) {
        if (fault === 'wrinkled' || fault === 'bent') {
          const shift = fault === 'bent' ? 0.28 * side * (v * v - 0.12) : 0.54 * dot * Math.sin(v * 12 + u * 2);
          const sx = Math.round(x + c * shift);
          const sy = Math.round(y + s * shift);
          value = original[(sy * width + sx) * 4] ?? value;
        }
        if (fault === 'shadow') value *= Math.min(1, Math.max(0.29, 0.6 + (u - 0.4 * v - spot) * 10));
        if (fault === 'glare' && Math.abs(u + v * 0.35 - (frame ? [-0.28, 0.27, 0.04][frame % 3]! : spot)) < 0.084) value = 255;
        if (fault === 'scratched' && Math.abs(u + v - spot) < 0.029) value = 250;
        if (fault === 'dirt' && Math.hypot(u - spot, v - 0.24) < 0.145) value = 25;
        if (fault === 'corner' && u < -0.28 && v < -0.28) value = 220;
        if (fault === 'dotted') {
          const distance = (t: number) => Math.abs(t - Math.round(t));
          if (Math.hypot(distance((u + 0.5) * side / dot - 0.5), distance((v + 0.5) * side / dot - 0.5)) > 0.45)
            value = conditions.white;
        }
      }
      const at = (y * width + x) * 4;
      picture.data[at] = picture.data[at + 1] = picture.data[at + 2] = value;
    }
  }
  return { picture, expected: label.text };
}

export function corrupt(symbol: BarcodeSymbol, n: number, damage: boolean) {
  const width = 112;
  const next = random(n);
  const side = symbol.width;
  const data = new Uint8ClampedArray(width * width * 4);
  const dark = next() * 130;
  const light = dark + 18 + next() * (237 - dark);
  const pitch = 2 + next() * 2;
  const rate = next() * 0.45 + 0.04;
  const cells = Uint8Array.from(symbol.data, (value, i) => {
    const x = i % side;
    const y = Math.floor(i / side);
    if (!damage && n % 2) return Number(next() < 0.5);
    const fixed = n % 3 === 0 ? (x < 7 && (y < 7 || y >= side - 7)) || (x >= side - 7 && y < 7)
      : n % 3 === 1 ? Math.max(Math.abs(x - (side >> 1)), Math.abs(y - (side >> 1))) < 6
        : !x || !y || x === side - 1 || y === side - 1;
    return Number((value === 0) !== (!fixed && next() < (damage ? rate : 0.5)));
  });
  for (let i = 0; i < width * width; i++) {
    const x = Math.floor((i % width - width / 2) / pitch + side / 2);
    const y = Math.floor((Math.floor(i / width) - width / 2) / pitch + side / 2);
    const ink = x >= 0 && x < side && y >= 0 && y < side && cells[y * side + x];
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = (ink ? dark : light) + 20 * (next() - 0.5);
    data[i * 4 + 3] = 255;
  }
  return { width, height: width, data };
}
