import { completeCode, isNamedBy, readAddressed } from '../shared/codes.js';
import { canPlace, type Anchor, type Placement, type Quad, type Spot } from '../shared/rack-photo.js';
import { isShelf, isTier, type RackView, type Thing } from '../shared/types.js';
import { api } from './api.js';
import { redrawPhoto } from './photos.js';
import { arrange, readRack } from './rack-scan/index.js';

export interface Proposal extends Placement {
  bin: Thing;
}

export interface Review {
  image: Blob;
  proposals: Proposal[];
  anchors: Anchor[];
  ignored: string[];
  otherRack: string[];
}

export async function reviewRack(rack: RackView, file: File, signal: AbortSignal, progress: (value: number) => void): Promise<Review> {
  const [{ width, height, codes }, { places }] = await Promise.all([readRack(file, signal, progress), api.overview()]);
  signal.throwIfAborted();
  const image = await redrawPhoto(file);
  if (!image) throw new Error('Could not open the photo. Choose another one.');
  const labels = new Map<string, Quad>();
  const bins: { id: string; level: string | null; label: Quad }[] = [];
  const anchors: Anchor[] = [];
  const ignored: string[] = [];
  const otherRack: string[] = [];
  const here = (id: string | null) => rack.levels.some(({ level }) => level.id === id);
  for (const { code, label } of codes) {
    const key = completeCode(code, location.host) ?? readAddressed(code);
    if (!key) continue;
    const thing = places.find((place) => isNamedBy(key, place));
    if (!thing) {
      ignored.push(key);
      continue;
    }
    const { id, parent } = thing;
    if (labels.has(id)) continue;
    labels.set(id, label);
    if (id === rack.shelf.id || here(id)) anchors.push({ id, label });
    else if (isShelf(thing) || isTier(thing)) otherRack.push(thing.name);
    else if (canPlace(thing)) bins.push({ id, label, level: here(parent) ? parent : null });
    else ignored.push(thing.name);
  }
  const previous: Spot[] = rack.levels.flatMap(({ things }) => things.flatMap(({ spot }) => spot ?? []));
  const levels = rack.levels.map(({ level: { id } }) => ({ id, ...(labels.has(id) && { label: labels.get(id)! }) }));
  const proposals = arrange({ width, height, bins, levels, previous })
    .map((placement) => ({ ...placement, bin: places.find(({ id }) => id === placement.id)! }));
  return { image: image.photo, proposals, anchors, ignored, otherRack };
}
