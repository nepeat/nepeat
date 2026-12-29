import type { Point, Quad, Spot } from '../../shared/rack-photo.js';

interface Input {
  width: number;
  height: number;
  bins: { id: string; level: string | null; label: Quad; middle?: Point }[];
  levels: { id: string; label?: Quad }[];
  previous: Spot[];
  usePreviousLevel?: boolean;
  fromBottom?: boolean;
}

const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(v, hi));
const centre = (q: Quad): Point => [
  q.reduce((s, p) => s + p[0], 0) / 4,
  q.reduce((s, p) => s + p[1], 0) / 4,
];

function median(numbers: number[], fallback = 0) {
  if (!numbers.length) return fallback;
  numbers.sort((a, b) => a - b);
  const mid = Math.floor(numbers.length / 2);
  return (numbers[mid]! + numbers[numbers.length - 1 - mid]!) / 2;
}

function fit(points: Point[], fallback: number, minGap: number) {
  const slopes: number[] = [];
  for (const [i, [x, y]] of points.entries()) {
    for (let j = 0; j < i; j++) {
      const [u, v] = points[j]!;
      if (Math.abs(u - x) > minGap) slopes.push((v - y) / (u - x));
    }
  }
  const slope = median(slopes, fallback);
  return { slope, offset: median(points.map(([x, y]) => y - slope * x)) };
}

function rackPlane(labels: Quad[]) {
  const direction = (axis: 0 | 1) => {
    const other = axis === 0 ? 1 : 0;
    const edges: Point[] = [];
    for (const q of labels) {
      const [a, b, c, d] = q;
      const end = axis === 0 ? b : d;
      const start = axis === 0 ? d : b;
      const delta = (k: number) => end[k]! - a[k]! + c[k]! - start[k]!;
      const slope = delta(other) / delta(axis);
      if (!Number.isFinite(slope)) continue;
      const mid = centre(q);
      edges.push([mid[other] - .5 - slope * (mid[axis] - .5), slope]);
    }
    const { slope, offset } = fit(edges, 0, .12);
    return [clamp(offset, -.6, .6), clamp(slope, -.85, .85)] as const;
  };
  const [h, dh] = direction(0);
  const [v, dv] = direction(1);
  const det = 1 - h * v;
  const flatten = ([u, w]: Point): Point => {
    const x = u - .5, y = w - .5;
    const d = Math.max(.3, 1 + ((dh - h * dv) * x + (dv - v * dh) * y) / det);
    return [(x - v * y) / d, (y - h * x) / d];
  };
  const photo = (x: number, y: number): Point => {
    const d = Math.max(.2, det - dh * x - dv * y);
    return [clamp(.5 + (x + v * y) / d), clamp(.5 + (y + h * x) / d)];
  };
  return { flatten, photo };
}

interface Located {
  id: string;
  label: Quad;
  x: number;
  y: number;
  known: number;
  before?: Spot;
}

function rows(bins: Located[], levels: Input['levels'], anchors: Point[], size: number, fromBottom: boolean) {
  const sorted = [...bins].sort((a, b) => a.y - b.y);
  const gaps = sorted.slice(1).map((b, i) => ({ i, gap: b.y - sorted[i]!.y }));
  const separation = fromBottom ? size * 9 : Math.min(size * 4, .5 / levels.length);
  const breaks = gaps.filter(({ gap }) => gap > separation).sort((a, b) => b.gap - a.gap).slice(0, levels.length - 1);
  const groups: Located[][] = [[]];
  for (const [i, bin] of sorted.entries()) {
    groups.at(-1)!.push(bin);
    if (breaks.some(g => g.i === i)) groups.push([]);
  }
  const centres = groups.map(group => median(group.map(b => b.y)));
  const known = bins.filter(b => b.known >= 0).map((b): Point => [b.known, b.y]);
  const spacing = median(centres.slice(1).map((y, i) => y - centres[i]!), size * 12);
  const markers = anchors.length > 1 ? anchors : known;
  const pitch = fit(markers, spacing, 0).slope;
  const step = pitch > separation * .75 ? pitch : spacing;
  const pole = levels.some(({ label }) => label && (centre(label)[0] > .85 ||
    Math.abs(label[3][1] - label[0][1]) > 3 * Math.abs(label[1][0] - label[0][0])));
  const offsets = anchors.length ? anchors.map(([i, y]) => y - (i + (pole ? .05 : .42)) * step) : known.map(([i, y]) => y - i * step);
  const origin = median(offsets, centres[0]!);
  const rows = levels.map((): Located[] => []);
  if (anchors.length === 1) {
    const [anchor, y] = anchors[0]!;
    const nearest = centres.reduce((best, v, i) => Math.abs(v - y) < Math.abs(centres[best]! - y) ? i : best, 0);
    const beside = pole ? nearest : centres.reduce((last, v, i) => v <= y + size ? i : last, -1);
    const several = new Set(known.map(([i]) => i)).size > 1;
    const clear = groups.length > 1 && spacing > 5 * size && (several || !known.length);
    for (const [i, group] of groups.entries()) {
      const index = clear ? anchor + i - beside : anchor;
      for (const bin of group) {
        const confirmed = clear && index === anchor && group.some(other => other.known === anchor);
        const destination = bin.known >= 0 && !confirmed ? bin.known : index;
        rows[clamp(destination, 0, levels.length - 1)]!.push(bin);
      }
    }
    return { rows, step: clear ? step : Math.max(step, size * 10) };
  }
  for (const [i, group] of groups.entries()) {
    for (const bin of group) {
      const y = pole ? bin.y : centres[i]!;
      const index = offsets.length ? Math.round((y - origin) / step) : fromBottom ? levels.length - groups.length + i : i;
      rows[clamp(index, 0, levels.length - 1)]!.push(bin);
    }
  }
  return { rows, step };
}

export function arrange({ width, height, bins, levels, previous, usePreviousLevel = true, fromBottom = false }: Input) {
  if (!bins.length || !levels.length) return [];
  const { flatten, photo } = rackPlane(bins.map(b => b.label));
  const old = new Map(previous.map(spot => [spot.id, spot]));
  const located = bins.map(({ id, level, label, middle }) => {
    const [x, y] = flatten(middle ?? centre(label));
    const before = old.get(id);
    const known = levels.findIndex(l => l.id === (level ?? (usePreviousLevel && before?.level)));
    return { id, label, x, y, before, known };
  });
  const anchors: Point[] = [];
  levels.forEach(({ label }, i) => {
    if (label) anchors.push([i, flatten(centre(label))[1]]);
  });
  const size = Math.max(1 / height, median(bins.map(({ label }) => flatten(label[3])[1] - flatten(label[0])[1])));
  const { rows: grouped, step } = rows(located, levels, anchors, size, fromBottom);
  const across = Math.max(1 / width, median(bins.map(({ label }) => flatten(label[1])[0] - flatten(label[0])[0])));
  const gaps = grouped.flatMap(row => {
    row.sort((a, b) => a.x - b.x);
    return row.slice(1).map((b, i) => b.x - row[i]!.x).filter(gap => gap > 3 * across);
  });
  const span = clamp(median(gaps, across * 9), across * 4, across * 13);
  const first = Math.min(...located.map(b => b.x)) - span / 2;
  const last = Math.max(...located.map(b => b.x)) + span / 2;
  const matches: Point[] = [];
  const scales = [];
  for (const { x, before } of located) {
    if (!before || before.width <= 0) continue;
    matches.push([x, before.left + before.width / 2]);
    scales.push(before.width / span);
  }
  const scale = median(scales, 1 / (last - first));
  const registration = fit(matches, scale, span * .45);
  const slope = registration.slope > 0 ? registration.slope : scale;
  const offset = median(matches.map(([x, centre]) => centre - x * slope), -first * slope);
  const lo = Math.min(0, first * slope + offset);
  const hi = Math.max(1, last * slope + offset);
  const fraction = (x: number) => clamp((x * slope + offset - lo) / (hi - lo));
  return grouped.flatMap((row, i) => row.map(({ id, label, x, y }) => {
    const column = row.filter(b => Math.abs(b.x - x) < span * .42 && (b.id === id || Math.abs(b.y - y) > 2 * size));
    const middle = median(column.map(b => b.x));
    const heights = column.filter(b => b.id !== id).map(b => Math.abs(b.y - y));
    const pitch = Math.min(...heights, step * .65, 8 * size);
    let left = middle - span * .48, right = middle + span * .48;
    const top = y - pitch * .62, bottom = y + pitch * .32;
    for (const other of row) {
      if (column.includes(other)) continue;
      if (other.x < middle) left = Math.max(left, (other.x + middle) / 2);
      else right = Math.min(right, (other.x + middle) / 2);
    }
    const box: Quad = [photo(left, top), photo(right, top), photo(right, bottom), photo(left, bottom)];
    const start = fraction(left);
    const floor = Math.max(...row.map(b => b.y));
    const stack = clamp((floor - y) / Math.max(step, floor - Math.min(...row.map(b => b.y))));
    return { id, level: levels[i]!.id, box, label, stack, left: start, width: fraction(right) - start };
  }));
}
