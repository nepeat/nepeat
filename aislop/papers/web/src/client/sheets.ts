import { uploadBytes, uploadIsTooLarge } from './api.js';

/** A chosen file or a photo. `start` begins another letter, and `long` on the first of a letter makes one page of it. */
export type Sheet = { file: File; start?: boolean; long?: boolean };
/** What is not sent yet, begun `at` that time. `next` is for the photo that comes. */
export type Draft = {
  id: string; at: number; mode: 'scan' | 'upload'; sheets: Sheet[]; next?: Omit<Sheet, 'file'>;
  digitalFor?: { id: string; replace?: string }; assembly?: string;
};

/** More of it can take longer on a slow line than the proxies wait. */
const target = 30_000_000;
const MAX_PHOTOS = 200;
const MOST_JOINED = 10;
export const pdf = (file: File) => file.type === 'application/pdf';

/** One group for each paper. A PDF always stands alone. */
export function letters(sheets: Sheet[]) {
  const groups: Sheet[][] = [];
  for (const [i, sheet] of sheets.entries()) {
    if (!i || sheet.start || pdf(sheet.file) || pdf(sheets[i - 1]!.file)) groups.push([]);
    groups.at(-1)!.push(sheet);
  }
  return groups;
}

/** Where the letter of the sheet `n` begins, and where the next one does. */
export function letterAt(sheets: Sheet[], n: number) {
  let from = 0;
  for (const letter of letters(sheets)) {
    if (n < from + letter.length) return { from, to: from + letter.length };
    from += letter.length;
  }
  return { from, to: from };
}

export const isLong = (letter: Sheet[]) => letter.length > 1 && !!letter[0]!.long;
export const isFull = (letter: Sheet[]) => letter.length >= MOST_JOINED;
export const canBeLong = (letter: Sheet[]) => letter.length > 1 && letter.length <= MOST_JOINED &&
  letter.every(({ file }) => file.type === 'image/jpeg' || file.type === 'image/png');

export function toggle(sheets: Sheet[], n: number, key: 'start' | 'long') {
  return sheets.map((sheet, i) => i === n ? { ...sheet, [key]: !sheet[key] } : sheet);
}

/** When the first page of a letter goes, the next one begins it. */
export function without(sheets: Sheet[], n: number) {
  const { from, to } = letterAt(sheets, n);
  return sheets.flatMap((sheet, i) => i === n ? [] : i === n + 1 && n === from && i < to ? [{ ...sheets[n]!, file: sheet.file }] : [sheet]);
}

/** The letters keep their lengths. Only the pages change places. */
export function swap(sheets: Sheet[], a: number, b: number) {
  return sheets.map((sheet, i) => i === a ? { ...sheet, file: sheets[b]!.file } : i === b ? { ...sheet, file: sheets[a]!.file } : sheet);
}

export function append({ sheets, next, ...draft }: Draft, files: File[]): Draft {
  return { ...draft, sheets: [...sheets, ...files.map((file, i) => i ? { file } : { ...next, file })] };
}

export function problem(sheets: Sheet[]) {
  for (const letter of letters(sheets)) {
    if (letter.length > MAX_PHOTOS) return 'Split the letter into groups of up to 200 photos.';
    if (uploadIsTooLarge(letter.map(sheet => sheet.file))) return pdf(letter[0]!.file) ? 'PDF over 95 MB' : 'Letter over 95 MB';
    if (isLong(letter) && !canBeLong(letter)) return isFull(letter) ? 'Long page: up to 10 photos' : 'Long page: JPEG or PNG only';
  }
}

export type Batch = { files: File[]; starts: number[]; long?: boolean; parts?: File[][] };

/** What goes in one upload each, in order. */
export function batches(sheets: Sheet[]) {
  const all: Batch[] = [];
  for (const letter of letters(sheets)) {
    const files = letter.map(sheet => sheet.file);
    const before = all.at(-1);
    if (isLong(letter)) all.push({ files, starts: [], long: true, parts: photoParts(files) });
    else if (files.length > 1 && uploadBytes(files) > target) all.push({ files, starts: [], parts: photoParts(files) });
    else if (before && !before.parts && before.files.length + files.length <= MAX_PHOTOS && uploadBytes([...before.files, ...files]) <= target) {
      if (!pdf(files[0]!) && !pdf(before.files.at(-1)!)) before.starts.push(before.files.length + 1);
      before.files.push(...files);
    } else all.push({ files, starts: [] });
  }
  return all;
}

/** What is sent at once of the photos of one paper. They stay as they are, and the server makes the paper of them. */
function photoParts(files: File[]) {
  const parts: File[][] = [];
  for (const file of files) {
    const last = parts.at(-1);
    if (last && uploadBytes([...last, file]) <= target) last.push(file);
    else parts.push([file]);
  }
  return parts;
}
