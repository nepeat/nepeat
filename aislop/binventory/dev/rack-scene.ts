import { createCanvas } from '@napi-rs/canvas';
import { encode } from 'uqr';
import type { Quad } from '../src/shared/rack-photo.js';
import type { Thing } from '../src/shared/types.js';

export function rackScene(bins: Thing[], levels: Thing[], labelled = true) {
  const canvas = createCanvas(1800, 1260);
  const pen = canvas.getContext('2d');
  const rect = (x: number, y: number, w: number, h: number, color: string, radius = 0) => {
    pen.fillStyle = color;
    pen.beginPath();
    pen.roundRect(x, y, w, h, radius);
    pen.fill();
  };
  const box = (x: number, y: number, w: number, h: number): Quad => [
    [x / 1800, y / 1260], [(x + w) / 1800, y / 1260], [(x + w) / 1800, (y + h) / 1260], [x / 1800, (y + h) / 1260],
  ];
  const label = (thing: Thing, x: number, y: number) => {
    const { data, size } = encode(thing.code.toUpperCase(), { border: 4 });
    const edge = size * 3;
    const left = Math.round(x - edge / 2), top = Math.round(y - edge / 2);
    rect(left, top, edge, edge, '#ffffff');
    data.forEach((row, j) => row.forEach((dark, i) => {
      if (dark) rect(left + i * 3, top + j * 3, 3, 3, '#101010');
    }));
    return box(left + 12, top + 12, edge - 24, edge - 24);
  };
  rect(0, 0, 1800, 1260, '#303439');
  const anchors = levels.map((level, row) => {
    const y = row * 600;
    rect(75, y + 30, 1650, 500, '#191b1f');
    rect(30, y + 530, 1740, 80, '#97613b');
    rect(30, y + 530, 1740, 12, '#bc895e');
    rect(30, y, 105, 640, '#69707a');
    rect(1665, y, 105, 640, '#69707a');
    for (let j = 0; j < 10; j++) for (const x of [66, 1701]) rect(x, y + 10 + 60 * j, 33, 42, '#303439', 14);
    return { id: level.id, label: labelled ? label(level, 84, y + 425) : box(84, y + 425, 10, 10) };
  });
  const placements = bins.map((bin, i) => {
    const x = 150 + (i % 3) * 510, y = 150 + Math.floor(i / 3) * 600;
    const color = ['#40758a', '#caa672', '#619074', '#619074', '#40758a', '#caa672'][i]!;
    rect(x + 12, y, 456, 377, color, 32);
    rect(x + 16, y + 22, 448, 50, '#0003');
    rect(x, y, 480, 48, color, 12);
    rect(x + 158, y + 87, 164, 33, '#0004', 11);
    rect(x + 175, y + 91, 130, 14, '#0004', 6);
    rect(x + 96, y + 152, 288, 110, '#ffffff', 6);
    pen.fillStyle = '#171717';
    pen.font = 'bold 22px sans-serif';
    pen.fillText(bin.name, x + 205, y + 203, 164);
    pen.font = '18px monospace';
    pen.fillText(bin.code, x + 205, y + 234, 164);
    return {
      id: bin.id, from: bin.parent, lastSeenAt: bin.lastSeenAt, level: levels[Math.floor(i / 3)]!.id,
      box: box(x, y, 480, 377), label: label(bin, x + 150, y + 207), left: (i % 3) / 3, width: .32,
    };
  });
  return { buffer: canvas.encodeSync('jpeg', 95), input: { base: null, bins: placements, anchors: labelled ? anchors : [] } };
}
