import type { Upload } from '../../src/shared/types.js';
import { demoPdfs } from './fixtures.js';
import { svg } from './pages.js';
import { card, filed, samplePaper, uploadPaper, type Entry } from './papers.js';

export const pdfPage = svg(`<rect x="70" y="65" width="710" height="235" fill="#e3eceb"/>
  <g font-family="sans-serif" fill="#1d5c63">
    <text x="110" y="175" font-size="54" font-weight="bold">PDF</text>
    <text x="110" y="245" font-size="30">Demo preview · original available</text>
  </g>`);

export function attachment(file: File) {
  const name = file.name.replace(/[/\\\u0000-\u001F\u007F]/g, '_').replace(/^\.+/, '_') || 'paper';
  const fallback = name.replace(/[^a-zA-Z0-9._ -]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

async function photo(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let uri = `data:${file.type};base64,`;
  const batch = 3 * 8192;
  for (let i = 0; i < bytes.length; i += batch) uri += btoa(String.fromCharCode(...bytes.subarray(i, i + batch)));
  return { uri, file };
}

function group(files: File[], starts: number[]) {
  const batches: File[][] = [];
  for (const [i, file] of files.entries()) {
    const previous = batches.at(-1);
    if (!starts.includes(i + 1) && file.type !== 'application/pdf' && previous && previous[0]!.type !== 'application/pdf') previous.push(file);
    else batches.push([file]);
  }
  return batches;
}

async function assemble(files: File[], id: string, long: boolean): Promise<Entry> {
  const first = files[0]!;
  const pdf = first.type === 'application/pdf';
  const sample = pdf ? demoPdfs.get(first.name) : undefined;
  const title = first.name.replace(/\.(pdf|jpe?g|png)$/i, '').trim() || 'Scan';
  const paper = sample ? samplePaper({ ...sample, id }) : uploadPaper(id, title, long ? 1 : files.length);
  const photos = pdf ? undefined : await Promise.all(files.map(photo));
  let original = first;
  if (photos && photos.length > 1) {
    const content = photos.map(({ uri }, i) =>
      `<image width="850" height="1100" y="${i * 1100}" href="${uri}"/>`).join('');
    original = new File([svg(content, photos.length)], `${title}.svg`, { type: 'image/svg+xml' });
  }
  const entry = filed(paper, sample, original, photos);
  if (long) entry.pages[0]!.source.joined = await photo(original);
  return entry;
}

export async function prepare(job: string, files: File[], starts: number[], publish: (entry: Entry, hash: string) => string, lookup: (id: string) => Entry | undefined, long = false) {
  const pending = await Promise.all(group(files, starts).map(async (batch, i) => {
    const entry = await assemble(batch, `${job}-${i}`, long);
    const file = entry.pages[0]!.source.original!;
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return { entry, hash: `${long}:${new Uint8Array(digest).join('.')}` };
  }));
  const ids: { id: string; alreadyHere: boolean }[] = [];
  let step = 0;
  const started = Date.now();
  return (poll = false): Upload | undefined => {
    const next = Math.min(3, Math.max(step + Number(poll), Math.floor((Date.now() - started) / 1000)));
    if (!next) return;
    if (!step) for (const { entry, hash } of pending.splice(0)) {
      const id = publish(entry, hash);
      ids.push({ id, alreadyHere: id !== entry.paper.id });
    }
    step = next;
    const papers = ids.flatMap(({ id, alreadyHere }) => {
      const entry = lookup(id);
      if (!entry || entry.deleted) return [];
      const { paper } = entry;
      if (!alreadyHere) paper.ready = step === 3 ? paper.pages : step === 1 ? 1 : Math.ceil(paper.pages * .61);
      return [{ ...card(entry), alreadyHere: alreadyHere || undefined }];
    });
    if (poll) return { job, joined: long || undefined, state: step === 3 ? 'done' : 'reading', papers };
  };
}
