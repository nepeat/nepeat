import { isNamedBy } from '../shared/codes.js';
import { canPlace, type Anchor, type Placement, type Point, type Quad, type RackEvidence, type Spot } from '../shared/rack-photo.js';
import { isShelf, isTier, type RackView, type Thing } from '../shared/types.js';
import { api } from './api.js';
import { openRackImage, redrawPhoto } from './photos.js';
import { arrange, readRack } from './rack-scan/index.js';
import { front, sample } from './rack-scan/front.js';
import { binColor, clearBorder, oldDesign } from './rack-scan/evidence.js';

export interface Proposal extends Placement {
  bin: Thing;
}

export interface Review {
  rack: RackView;
  available: Thing[];
  evidence: (proposal: Proposal) => RackEvidence;
  proposals: Proposal[];
  anchors: Anchor[];
  ignored: string[];
  otherRack: string[];
}

export interface ScanResult {
  image: Blob;
  levels: Thing[];
  review: Review | null;
  choose: (level: Thing | null) => Promise<Review>;
}

export async function reviewRack(start: RackView, file: File, signal: AbortSignal,
  progress: (value: number, image: Blob, boxes: Proposal[]) => void): Promise<ScanResult> {
  const [image, { places }] = await Promise.all([redrawPhoto(file, 2000, openRackImage), api.overview()]);
  if (!image) throw new Error('Could not open the photo. Choose another one.');
  signal.throwIfAborted();
  const picture = await sample(image.photo);
  const { width, height, codes } = await readRack(file, signal, (value, reading) => {
    const bins = reading.codes.flatMap(({ code, label }) => {
      const bin = places.find((place) => isNamedBy(code, place));
      return bin && canPlace(bin) ? [{ id: bin.id, label, level: null }] : [];
    });
    const boxes = arrange({ ...reading, bins, levels: start.levels.map(({ level }) => level), previous: [] })
      .map((box) => ({ ...box, bin: places.find(({ id }) => id === box.id)! }));
    progress(value, image.photo, boxes);
  });
  signal.throwIfAborted();
  const labels = new Map<string, Quad>();
  const printed = new Map<string, string>();
  const ignored: string[] = [];
  const known = new Map(places.map((place) => [place.id, place]));
  for (const { code, label } of codes) {
    const thing = places.find((place) => isNamedBy(code, place)) ??
      (/^itm-/i.test(code) ? (await api.scan(code)).find((item) => isNamedBy(code, item)) : undefined);
    if (!thing) {
      ignored.push(code);
      continue;
    }
    known.set(thing.id, thing);
    labels.set(thing.id, label);
    printed.set(thing.id, code);
  }

  const levels = places.filter(isTier).sort((a, b) => Number(b.parent === start.shelf.id) - Number(a.parent === start.shelf.id));
  const found = [...labels].map(([id, label]) => ({ thing: known.get(id)!, label }));
  const propose = (rack: RackView, chosen?: string): Review => {
    const anchors: Anchor[] = [];
    const otherRack: string[] = [];
    const bins = new Map<string, { id: string; level: string | null; label: Quad; code: string; middle: Point }>();
    const here = (id: string | null) => rack.levels.some(({ level }) => level.id === id);
    const others = new Set<string>();
    for (const { thing, label } of found) {
      if (thing.id === rack.shelf.id || here(thing.id)) anchors.push({ id: thing.id, label });
      else if (isShelf(thing) || isTier(thing)) {
        otherRack.push(thing.name);
        others.add(isShelf(thing) ? thing.id : thing.parent!);
      }
    }
    const skipped = [...ignored];
    for (const { thing, label } of found) {
      if (isTier(thing) || isShelf(thing)) continue;
      const owner = thing.slot || thing.type !== 'bin' ? thing.path.filter(canPlace).at(-1) : undefined;
      if (owner && (labels.has(owner.id) || !thing.slot)) continue;
      const bin = owner ? known.get(owner.id) : thing;
      if (!bin || (!canPlace(bin) && !(bin.type === 'asset' && here(bin.parent))) ||
          bin.path.some(({ id }) => others.has(id))) {
        skipped.push(thing.name);
        continue;
      }
      const middle = front(picture, label, bin.binColor);
      const existing = bins.get(bin.id);
      if (existing) existing.middle = [(existing.middle[0] + middle[0]) / 2, (existing.middle[1] + middle[1]) / 2];
      else bins.set(bin.id, { id: bin.id, label, middle, level: anchored && here(bin.parent) ? bin.parent : null, code: printed.get(thing.id)! });
    }
    const previous: Spot[] = rack.levels.flatMap(({ things }) => things.flatMap(({ spot }) => spot ?? []));
    const measured = chosen ? rack.levels.slice(0, rack.levels.findIndex(({ level }) => level.id === chosen) + 1).map(({ level }) => ({ id: level.id }))
      : rack.levels.map(({ level: { id } }) => ({ id, ...(labels.has(id) && { label: labels.get(id)! }) }));
    const proposals = arrange({ width, height, bins: [...bins.values()], levels: measured, previous, usePreviousLevel: false, fromBottom: !!chosen }).map((placement) => {
      const bin = known.get(placement.id)!;
      const code = bins.get(bin.id)!.code;
      return { ...placement, bin, code, level: bin.type === 'asset' ? bin.parent! : placement.level };
    });
    const available = places.filter(bin => canPlace(bin) && here(bin.parent));
    const evidence = ({ code, bin, box, label }: Proposal): RackEvidence => {
      if (!canPlace(bin) || !code || !label) return {};
      const color = binColor(picture, box);
      const labelIssue = !isNamedBy(code, bin) ? undefined : code === bin.oldCode ? 'code' :
        oldDesign(picture, label) ? 'design' :
          codes.find(c => c.code === code)?.recovered && clearBorder(picture, label) ? 'illegible' : undefined;
      return { color: color === bin.binColor ? undefined : color, labelIssue };
    };
    return { rack, proposals, available, anchors, ignored: skipped, otherRack, evidence };
  };
  const anchored = start.levels.some(({ level }) => labels.has(level.id));
  return {
    image: image.photo, levels, review: anchored ? propose(start) : null,
    choose: async (level) => {
      if (!level) return propose(start);
      const rack = level.parent === start.shelf.id ? start : (await api.detail(level.parent!)).racks?.[0];
      if (!rack || rack.shelf.id !== level.parent) throw new Error('This shelf changed. Open it again.');
      return propose(rack, level.id);
    },
  };
}
