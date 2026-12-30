/** Joins the reports of one scan. Takes them in any order, twice, counted from 0 or 1, and with the counters in either byte order. */
import { join, readBe16 } from './bytes.js';
import { SIGNATURE } from './code-types.js';
import { In } from './snapi.js';

export interface RawReport { id: number; data: Uint8Array }

export interface Part {
  /** Same for all parts of a scan: report, code type, and the count as it came. */
  scan: string;
  /** The readings of count and index that are possible, big-endian first. */
  readings: { count: number; index: number }[];
  codeType: number;
  data: Uint8Array;
  raw: RawReport;
}

export class PartsMissing extends Error {
  constructor(readonly codeType: number, readonly reports: RawReport[], readonly count: number | undefined) {
    super(`Part of a scan is missing: ${reports.length} of ${count ?? 'more'} came`);
    this.name = 'PartsMissing';
  }
}

export function readPart(id: number, data: Uint8Array): Part {
  const long = id === In.longScan;
  const head = long ? 7 : 5;
  if (data.length < head || data.length < head + data[head - 3]!) throw new Error('Broken scan report');
  const swapped = (at: number) => data[at]! | data[at + 1]! << 8;
  const codeType = swapped(head - 2);
  return {
    scan: [id, codeType, ...data.subarray(0, long ? 2 : 1)].join(' '),
    readings: long
      ? [{ count: readBe16(data, 0), index: readBe16(data, 2) }, { count: swapped(0), index: swapped(2) }]
      : [{ count: data[0]!, index: data[1]! }],
    codeType,
    data: data.slice(head, head + data[head - 3]!),
    raw: { id, data: data.slice() },
  };
}

/** How a scan ended that no further part came for. */
export interface Ended { codeType: number; data?: Uint8Array; missing?: PartsMissing }

const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, at) => byte === b[at]);

/** The bytes that a signature says it has: format, type, length (4), picture. */
const SIGNATURE_HEAD = 6;
const declared = (data: Uint8Array) => data.length < SIGNATURE_HEAD ? Infinity
  : SIGNATURE_HEAD + new DataView(data.buffer, data.byteOffset).getUint32(2);

/** Collects the parts of one scan. A part is kept once, under its index in the first reading. */
class Collection {
  readonly parts = new Map<number, Part>();
  private bytes = 0;
  private last = 0;
  /** What a signature says its length is, once its first part is here. */
  private needs?: number;

  constructor(readonly first: Part) {}

  get all() { return [...this.parts.values()]; }

  private get signature() { return this.first.codeType === SIGNATURE; }

  /** The one-byte counter of the short report starts again after 255. Only a signature is that long. */
  private index(part: Part): number {
    const { index } = part.readings[0]!;
    if (part.readings.length > 1 || !this.signature) return index;
    const near = index + Math.round((this.last - index) / 256) * 256;
    return near < 0 ? index : near;
  }

  /** The same scan: the same count, or at least the next index or the same part again. */
  private follows(part: Part): boolean {
    if (part.scan === this.first.scan) return true;
    if (part.raw.id !== this.first.raw.id || part.codeType !== this.first.codeType) return false;
    const last = this.parts.get(this.last)!;
    return part.readings.some(({ index }, reading) => index - last.readings[reading]!.index === 1) || equal(part.raw.data, last.raw.data);
  }

  /** False when the part belongs to another scan. */
  add(part: Part): boolean {
    if (this.parts.size && !this.follows(part)) return false;
    const index = this.index(part);
    const known = this.parts.get(index);
    if (known) return equal(known.data, part.data);
    this.parts.set(index, part);
    this.last = index;
    this.bytes += part.data.length;
    return true;
  }

  /**
   * The parts in order, when one reading of the counters makes them complete.
   * A signature is complete when it has the length that it states, whatever its counters say.
   * One part of 1 can also be the first of 256, so it counts only when nothing followed.
   */
  whole(ended = false): Uint8Array | undefined {
    if (this.signature && !ended && this.bytes < (this.needs ?? 0)) return undefined;
    for (const reading of this.first.readings.keys()) {
      const { count } = this.first.readings[reading]!;
      const counted = this.parts.size === count && (count > 1 || ended || this.first.readings.length === 1);
      if (!counted && !this.signature) continue;
      const sorted = [...this.parts].map(([key, part]) => ({ at: reading ? part.readings[reading]!.index : key, data: part.data })).sort((a, b) => a.at - b.at);
      const first = sorted[0]!.at;
      if (first > 1 || !sorted.every(({ at }, index) => at === first + index)) continue;
      const data = join(sorted.map(one => one.data));
      if (!this.signature) return data;
      this.needs = declared(data);
      if (data.length >= this.needs || counted && ended) return data;
    }
    return undefined;
  }

  missing(): PartsMissing {
    const { size } = this.parts;
    const counts = this.first.readings.map(({ count }) => count).filter(count => count >= size);
    return new PartsMissing(this.first.codeType, this.all.map(part => part.raw), counts.length ? Math.min(...counts) : undefined);
  }
}

export class ScanParts {
  private now?: Collection;
  /** The parts of the scan before, to know them again when the scanner repeats one. */
  private done: Part[] = [];

  get waiting() { return this.now !== undefined; }

  push(part: Part): { data?: Uint8Array; before?: Ended } {
    let before: Ended | undefined;
    this.now ??= new Collection(part);
    if (!this.now.add(part)) {
      before = this.give();
      this.now = new Collection(part);
      this.now.add(part);
    }
    const data = this.now.whole();
    if (data) {
      this.done = this.now.parts.size > 1 ? this.now.all : [];
      this.now = undefined;
    }
    return { data, before };
  }

  /** Gives up on what has come so far. Nothing is missing when these were only repeats of the scan before. */
  give(): Ended | undefined {
    const { now } = this;
    this.now = undefined;
    if (!now || now.all.every(part => this.done.some(one => equal(one.raw.data, part.raw.data)))) return undefined;
    const { codeType } = now.first;
    const data = now.whole(true);
    return data ? { codeType, data } : { codeType, missing: now.missing() };
  }
}
