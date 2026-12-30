import type { Placement, Point, Quad } from '../../shared/rack-photo.js';

const clamp = (x: number, low = 0, high = 1) => Math.max(low, Math.min(high, x));

function span(box: Quad) {
  const left = (box[0][0] + box[3][0]) / 2;
  const width = (box[1][0] + box[2][0]) / 2 - left;
  const top = (box[0][1] + box[1][1]) / 2;
  const height = (box[2][1] + box[3][1]) / 2 - top;
  return { left, width, height, middle: top + height / 2 };
}

export function adjust<T extends Placement>(item: T, corner: number, dx: number, dy: number): T {
  const { box } = item;
  if (corner === 4) {
    const xs = box.map(p => p[0]), ys = box.map(p => p[1]);
    dx = clamp(dx, -Math.min(...xs), 1 - Math.max(...xs));
    dy = clamp(dy, -Math.min(...ys), 1 - Math.max(...ys));
  }
  const moved = box.map(([x, y], i): Point => i === corner || corner === 4 ? [clamp(x + dx), clamp(y + dy)] : [x, y]) as Quad;
  for (const [i, a] of moved.entries()) {
    const b = moved[(i + 1) % 4]!, c = moved[(i + 2) % 4]!;
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < .0001) return item;
  }
  const before = span(box), after = span(moved);
  if (after.width < .025 || after.height < .025) return item;
  const scale = item.width / Math.max(.025, before.width);
  const width = clamp(after.width * scale, .01, 1);
  const left = clamp(item.left + (after.left - before.left) * scale, 0, 1 - width);
  const stack = clamp((item.stack ?? 0) + (before.middle - after.middle) / Math.max(.1, 4 * before.height));
  return { ...item, box: moved, left, width, stack };
}
