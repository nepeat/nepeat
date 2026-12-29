import type { Point } from '../../shared/rack-photo.js';

function normalize(points: readonly Point[]) {
  const x = points.reduce((s, p) => s + p[0], 0) / points.length;
  const y = points.reduce((s, p) => s + p[1], 0) / points.length;
  const scale = points.reduce((s, p) => s + Math.hypot(p[0] - x, p[1] - y), 0) / points.length;
  return {
    local: ([u, v]: Point): Point => [(u - x) / scale, (v - y) / scale],
    original: (u: number, v: number): Point => [u * scale + x, v * scale + y],
  };
}

export function homography(from: readonly Point[], to: readonly Point[]): ((p: Point) => Point) | null {
  if (from.length < 4 || from.length !== to.length) return null;
  const source = normalize(from);
  const target = normalize(to);
  const matrix = Array.from({ length: 8 }, () => new Float64Array(9));
  const accumulate = (row: number[]) => {
    for (const [i, line] of matrix.entries()) {
      for (const [j, v] of row.entries()) line[j] = line[j]! + row[i]! * v;
    }
  };
  for (const [i, point] of from.entries()) {
    const [x, y] = source.local(point);
    const [u, v] = target.local(to[i]!);
    accumulate([x, y, 1, 0, 0, 0, -x * u, -y * u, u]);
    accumulate([0, 0, 0, x, y, 1, -x * v, -y * v, v]);
  }
  for (let i = 0; i < 8; i++) {
    for (let j = i + 1; j < 8; j++) {
      if (Math.abs(matrix[j]![i]!) > Math.abs(matrix[i]![i]!)) [matrix[i], matrix[j]] = [matrix[j]!, matrix[i]!];
    }
    const row = matrix[i]!;
    const divisor = row[i]!;
    if (!Number.isFinite(divisor) || Math.abs(divisor) < 1e-9) return null;
    for (let k = i; k <= 8; k++) row[k] = row[k]! / divisor;
    for (const other of matrix) {
      if (other === row) continue;
      const factor = other[i]!;
      for (let k = i; k <= 8; k++) other[k] = other[k]! - row[k]! * factor;
    }
  }
  const h = matrix.map(row => row[8]!);
  const determinant = h[0]! * (h[4]! - h[5]! * h[7]!) - h[1]! * (h[3]! - h[5]! * h[6]!)
    + h[2]! * (h[3]! * h[7]! - h[4]! * h[6]!);
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-9) return null;
  return (p) => {
    const [x, y] = source.local(p);
    const w = h[6]! * x + h[7]! * y + 1;
    return target.original((h[0]! * x + h[1]! * y + h[2]!) / w, (h[3]! * x + h[4]! * y + h[5]!) / w);
  };
}
