import { completeCode, isSame } from '../../shared/codes.js';
import type { Anchor, Point, Quad } from '../../shared/rack-photo.js';
import type { RackView } from '../../shared/types.js';
import type { Sighting } from '../scanning/types.js';
import { homography } from './homography.js';

export const boxesOf = (rack: RackView) => rack.levels.flatMap(({ things }) =>
  things.flatMap((bin) => bin.spot ? [{ ...bin.spot, bin }] : []));
type Box = ReturnType<typeof boxesOf>[number];
type Match = { from: Quad; to: Quad };

const average = (points: Point[]): Point => [
  points.reduce((s, p) => s + p[0], 0) / points.length,
  points.reduce((s, p) => s + p[1], 0) / points.length,
];
const difference = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];

function axes([a, b, c, d]: Quad) {
  return {
    center: average([a, b, c, d]),
    u: difference(average([b, c]), average([a, d])),
    v: difference(average([c, d]), average([a, b])),
  };
}

function local({ from, to }: Match) {
  const source = axes(from), live = axes(to);
  const det = cross(source.u, source.v);
  if (det < 1e-7 || cross(live.u, live.v) < 1e-7) return null;
  return (point: Point): Point => {
    const delta = difference(point, source.center);
    const x = cross(delta, source.v) / det, y = cross(source.u, delta) / det;
    return [live.center[0] + x * live.u[0] + y * live.v[0], live.center[1] + x * live.u[1] + y * live.v[1]];
  };
}

function locate(matches: Match[]) {
  if (!matches.length) return null;
  if (matches.length === 1) return local(matches[0]!);
  return homography(matches.flatMap(m => m.from), matches.flatMap(m => m.to));
}

function markers(sightings: Sighting[], width: number, height: number, host: string) {
  const hits = new Map<string, Quad>();
  for (const { raw, outline, format } of sightings) {
    if (format !== 'QRCode' || outline.length !== 4) continue;
    const code = completeCode(raw, host);
    if (!code) continue;
    const p = outline.map(([x, y]): Point => [x / width, y / height]);
    const start = p.reduce((best, q, i) => q[0] + q[1] < p[best]![0] + p[best]![1] ? i : best, 0);
    hits.set(code, [...p.slice(start), ...p.slice(0, start)] as Quad);
  }
  return hits;
}

function visible(box: Quad) {
  const xs = box.map(p => p[0]), ys = box.map(p => p[1]);
  const area = cross(difference(box[1], box[0]), difference(box[3], box[0]));
  return area > .0001 && area < 5 && box.flat().every(v => Math.abs(v) < 4) &&
    Math.min(...xs) < 1 && Math.max(...xs) > 0 && Math.min(...ys) < 1 && Math.max(...ys) > 0;
}

export function trackRack(rack: RackView, host: string) {
  const boxes = boxesOf(rack);
  const groups = (rack.photos ?? []).map(({ photo, anchors }) => {
    const bins = boxes.filter(b => b.photo === photo);
    const labels: (Anchor & { code?: string | undefined })[] = [...anchors, ...bins.flatMap(({ id, label, code }) => label ? [{ id, label, code }] : [])];
    return { bins, labels };
  }).filter(({ bins }) => bins.length);
  const held = new Map<string, { at: number; item: Box }>();
  return (sightings: Sighting[], width: number, height: number, now: number) => {
    const hits = markers(sightings, width, height, host);
    const seen = new Set<string>();
    for (const [id, last] of held) if (now - last.at > 650) held.delete(id);
    for (const { bins, labels } of groups) {
      const matches: Match[] = [];
      for (const { id, label, code } of labels) {
        const hit = [...hits].find(([key]) => isSame(key, id) || isSame(key, code));
        if (!hit) continue;
        seen.add(id);
        matches.push({ from: label, to: hit[1] });
      }
      const project = locate(matches);
      if (!project) continue;
      for (const item of bins) {
        const box = item.box.map(project) as Quad;
        if (!visible(box)) continue;
        const old = held.get(item.id)?.item.box;
        if (old && Math.hypot(...difference(average(box), average(old))) < .08) {
          for (const [i, [x, y]] of box.entries()) box[i] = [x * .65 + old[i]![0] * .35, y * .65 + old[i]![1] * .35];
        }
        held.set(item.id, { at: now, item: { ...item, box } });
      }
    }
    return { boxes: [...held.values()].map(({ item }) => item), seen };
  };
}
