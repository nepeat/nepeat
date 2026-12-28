import { clearAsin, isFnsku, isGtin, pieceLabel, retailKey, type PieceLabel } from '../shared/amazon.js';
import { builtInRules, guessCode, isCode39, readFactoryLabel } from '../shared/label-rules.js';
import type { LabelField } from '../shared/labels.js';
import { plainNumber, readPpid } from '../shared/units.js';
import { toLabelCode } from './decoder.js';
import { openPhoto } from './scanning/pictures.js';
import { readPicture } from './scanning/reader.js';
import type { Point, Sighting } from './scanning/types.js';

export interface FlowUnit {
  serialNumber: string;
  identifiers: string[];
  partNumbers: string[];
  review: boolean;
  /** What to check, if it is not which numbers belong together. */
  question?: string;
}

export const productCode = (text: string) => clearAsin(text) ?? (isGtin(text) ? text : null);

export function labelledPiece(piece: PieceLabel, product?: string): FlowUnit {
  const number = piece.gtin ?? product;
  return { serialNumber: '', identifiers: [piece.identifier], partNumbers: number ? [number] : [], review: true };
}

function position({ outline }: Sighting) {
  const [[x1, y1] = [0, 0], [x2, y2] = [0, 0]] = outline;
  const width = Math.hypot(x2 - x1, y2 - y1);
  const centre = (axis: 0 | 1) => outline.reduce((sum, point) => sum + point[axis], 0) / (outline.length || 1);
  return { x: centre(0), y: centre(1), width, angle: Math.atan2(y2 - y1, x2 - x1) };
}

type Mark = ReturnType<typeof position> & { value: string; source: number; repeated: boolean };

function onLabel(serial: Mark, other: Mark, field: 'identifier' | 'partNumber') {
  if (!serial.width || !other.width || Math.cos(serial.angle - other.angle) < 0.85) return false;
  const dx = (other.x - serial.x) / serial.width;
  const dy = (other.y - serial.y) / serial.width;
  const across = dx * Math.cos(serial.angle) + dy * Math.sin(serial.angle);
  const down = dy * Math.cos(serial.angle) - dx * Math.sin(serial.angle);
  if (Math.abs(across) > 0.55) return false;
  if (field === 'partNumber') return Math.abs(down) <= 0.6;
  const scale = other.width / serial.width;
  return scale >= 0.2 && scale <= 1.25 && down > 0.1 && down <= 1.25;
}

function unique(marks: Mark[]) {
  const found = new Map<string, Mark>();
  for (const mark of marks) {
    const key = plainNumber(mark.value);
    const previous = found.get(key);
    if (!previous) found.set(key, mark);
    else if (Math.hypot(mark.x - previous.x, mark.y - previous.y) > Math.max(mark.width, previous.width) * 0.35)
      previous.repeated = true;
  }
  return [...found.values()].sort((a, b) => a.y - b.y || a.x - b.x);
}

export async function groupFlowUnits(sightings: readonly Sighting[]): Promise<FlowUnit[]> {
  const points = sightings.flatMap(({ outline }) => outline);
  const width = Math.max(1, ...points.map(([x]) => x));
  const height = Math.max(1, ...points.map(([, y]) => y));
  const codes = sightings.map((sighting) => toLabelCode(sighting, { width, height }));
  if (readFactoryLabel(codes)) return [];
  const pieces = new Map<string, PieceLabel>();
  const products = new Map<string, string>();
  for (const { text } of codes) {
    const piece = pieceLabel(text);
    if (piece) pieces.set(piece.identifier, piece);
    const product = productCode(text);
    if (product) products.set(retailKey(product), product);
  }
  const product = products.size === 1 ? [...products.values()][0] : undefined;
  if (pieces.size) {
    const others = sightings.filter((_, index) => !pieceLabel(codes[index]!.text) && !productCode(codes[index]!.text));
    const units = others.length ? (await groupFlowUnits(others)).filter(({ serialNumber }) => serialNumber) : [];
    const labelled = [...pieces.values()].map((piece) => labelledPiece(piece, pieces.size === 1 ? product : undefined));
    const [unit] = units;
    if (!unit) return labelled;
    if (labelled.length > 1 || units.length > 1) {
      return labelled.map((piece) => ({ ...piece, question: 'The photo has serial numbers too. Take one of this box alone to keep its own.' }));
    }
    const [{ identifiers, partNumbers }] = labelled as [FlowUnit];
    return [{ ...unit, identifiers: [...identifiers, ...unit.identifiers], partNumbers: [...new Set([...partNumbers, ...unit.partNumbers])], review: true }];
  }
  if (product && codes.every(({ text }) => productCode(text))) {
    return [{ serialNumber: '', identifiers: [], partNumbers: [product], review: true }];
  }
  const findings = await builtInRules.read(codes);
  const mark = (source: number, value: string): Mark => ({
    ...position(sightings[source]!), value, source, repeated: false,
  });
  const marks = (field: LabelField) => findings.flatMap((finding) => {
    if (finding.field !== field) return [];
    return finding.codes.filter((source) => !isCode39(codes[source]!.format)).map((source) => mark(source, finding.value));
  });
  const serials = unique(marks('serialNumber'));
  const identifiers = unique(marks('identifier'));
  const parts = marks('partNumber');
  const units: FlowUnit[] = [];
  const paired = new Set<Mark>();
  const ppids = serials.filter(({ value }) => readPpid(value));
  for (const serial of serials) {
    const isPpid = ppids.includes(serial);
    const candidates = isPpid ? identifiers.filter((identifier) => onLabel(serial, identifier, 'identifier')) : [];
    const [only] = candidates;
    const match = only && candidates.length === 1 && !serial.repeated && !only.repeated &&
      !serials.some((other) => other !== serial && onLabel(other, only, 'identifier'));
    if (match) paired.add(only);
    const own = parts.filter((part) => part.source === serial.source);
    const nearby = parts.filter((part) => part.source !== serial.source && onLabel(serial, part, 'partNumber') &&
      !serials.some((other) => other !== serial && (part.source === other.source || onLabel(other, part, 'partNumber'))));
    // Without a marked part number on the same label, an S can be the first letter of the number itself.
    const whole = codes[serial.source]!.text;
    const isDoubtful = whole === `S${serial.value}` && !nearby.length;
    units.push({
      serialNumber: isDoubtful ? whole : serial.value,
      identifiers: match ? [only.value] : [],
      partNumbers: [...new Set([...own, ...nearby].map(({ value }) => value))],
      review: isDoubtful || serial.repeated || (isPpid && !match),
      ...(isDoubtful && { question: 'Check the serial number. The S in front may only be a mark on the label.' }),
    });
  }
  for (const identifier of identifiers) {
    if (!paired.has(identifier))
      units.push({ serialNumber: '', identifiers: [identifier.value], partNumbers: [], review: true });
  }
  if (!units.length && !parts.length) {
    const guesses = codes.flatMap(({ text, format }, source) => {
      if (format !== 'Code128' || productCode(text) || isFnsku(text) || guessCode({ text })[0]?.field === null) return [];
      if (!/^[A-Z0-9._-]{7,50}$/i.test(text) || !/\d/.test(text) || /^[A-Z0-9]{6}-[A-Z0-9]{3}$/i.test(text)) return [];
      return [mark(source, text)];
    });
    for (const { value, repeated } of unique(guesses)) {
      if (!repeated) units.push({ serialNumber: value, identifiers: [], partNumbers: [], review: true });
    }
  }
  return units;
}

export async function readFlowPhoto(file: Blob): Promise<FlowUnit[]> {
  const picture = await openPhoto(file, 4400);
  const sightings = await readPicture(picture, true);
  const units = await groupFlowUnits(sightings);
  if (Math.max(picture.width, picture.height) <= 1800 || (units.length && units.every((unit) => !unit.review))) return units;
  const smaller = await openPhoto(file, 1800);
  const original = ([x, y]: Point): Point => [x * picture.width / smaller.width, y * picture.height / smaller.height];
  const extra = await readPicture(smaller, true);
  return groupFlowUnits([...sightings, ...extra.map((s) => ({ ...s, outline: s.outline.map(original) }))]);
}
