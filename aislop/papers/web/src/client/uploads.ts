import { uploadBytes } from './api.js';

/** More of it can take longer on a slow line than the proxies wait. */
const target = 30_000_000;
export const isLarge = (files: File[]) => files.length > 1 && uploadBytes(files) > target;
export const pdf = (file: File) => file.type === 'application/pdf' || (!file.type && /\.pdf$/i.test(file.name));

export function uploadParts(files: File[], starts: number[]) {
  const breaks = new Set(starts);
  const parts: { files: File[]; starts: number[] }[] = [];
  let from = 0;
  for (let end = 1; end <= files.length; end++) {
    if (end < files.length && !pdf(files[end - 1]!) && !pdf(files[end]!) && !breaks.has(end + 1)) continue;
    const paper = files.slice(from, end);
    const previous = parts.at(-1);
    if (previous && uploadBytes([...previous.files, ...paper]) <= target) {
      if (breaks.has(from + 1)) previous.starts.push(previous.files.length + 1);
      previous.files.push(...paper);
    } else parts.push({ files: paper, starts: [] });
    from = end;
  }
  return parts;
}

/** What is sent at once of the photos of one paper. They stay as they are, and the server makes the paper of them. */
export function photoParts(files: File[]) {
  const parts: File[][] = [];
  for (const file of files) {
    const last = parts.at(-1);
    if (last && uploadBytes([...last, file]) <= target) last.push(file);
    else parts.push([file]);
  }
  return parts;
}
