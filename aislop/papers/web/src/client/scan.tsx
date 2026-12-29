import { useRedaction } from './cover.js';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Dialog } from './ui.js';
import { Icon } from './icons.js';
import { uploadIsTooLarge } from './api.js';
import { pdf } from './uploads.js';
import { LongPage, Preview } from './long-page.js';

export function Scan({ close, upload, files, set, wide, error, initialStarts, long, setLong }: {
  close: () => void; error?: string; initialStarts: number[]; upload: (files: File[], starts: number[], long?: boolean) => void;
  files: File[]; set: (files: File[]) => void; wide: boolean; long: boolean; setLong: (long: boolean) => void;
}) {
  const { hide, match } = useRedaction();
  const camera = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [leaving, setLeaving] = useState(false);
  const [marks, mark] = useState(initialStarts);
  const starts = marks.filter(n => n <= files.length);
  const pending = marks.includes(files.length + 1);
  const tooLarge = files.some(file => pdf(file) && uploadIsTooLarge([file]));
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [files.length, pending]);
  function remove(i: number) {
    const remaining = files.filter((_, n) => n !== i);
    const last = remaining.length + Number(pending);
    mark([...new Set(marks.map(n => n > i + 1 ? n - 1 : n).filter(n => n > 1 && n <= last))]);
    set(remaining);
  }
  const add = (input: HTMLInputElement) => {
    set([...files, ...Array.from(input.files ?? [])]);
    input.value = '';
  };
  const leave = () => files.length ? setLeaving(!leaving) : close();
  const discard = leaving && <div class="answers" role="group" aria-label="Discard">
    <button onClick={() => setLeaving(false)}>Keep</button>
    <button class="primary" onClick={close}>Discard {files.length === 1 ? '1 file' : `${files.length} files`}</button>
  </div>;
  if (long) return <LongPage files={files} set={set} back={() => setLong(false)} close={leave} discard={discard}
    error={error} upload={() => upload(files, [], true)} wide={wide} />;
  const canJoin = !marks.length && files.length <= 10 && !files.some(pdf);
  return <Dialog title={wide ? 'Add' : 'Scan'} close={leave} look="scan">
    <input hidden type="file" accept="image/jpeg,image/png" capture="environment" ref={camera} onChange={e => add(e.currentTarget)} />
    <input hidden type="file" accept="image/jpeg,image/png,application/pdf" multiple ref={picker} onChange={e => add(e.currentTarget)} />
    <ul class="rows" ref={list}>{files.map((file, i) => <li key={i}>
      {i > 0 && !pdf(files[i - 1]!) && !pdf(file) &&
        <button class="letter-break" aria-pressed={starts.includes(i + 1)}
          onClick={() => mark(starts.includes(i + 1) ? marks.filter(n => n !== i + 1) : [...marks, i + 1].sort((a, b) => a - b))}>
          {starts.includes(i + 1) ? 'New letter' : 'Start a letter here'}
        </button>}
      <div class="row">{match ? <Icon name="paper" /> : <Preview file={file} />}<span class="row-main">{hide(file.name)}</span>
        <button aria-label={`Remove ${hide(file.name, true)}`} onClick={() => remove(i)}><Icon name="close" /></button>
      </div>
    </li>)}</ul>
    {error && <p role="alert">{hide(error)}</p>}
    {tooLarge && <p role="alert">Remove the PDF over 95 MB to continue.</p>}
    {!leaving && !!files.length && !pdf(files.at(-1)!) && <button class="letter-break" aria-pressed={pending}
      onClick={() => mark(pending ? starts : [...starts, files.length + 1])}>{pending ? 'New letter · Cancel' : 'Next letter'}</button>}
    {discard || <div class="answers">
      {!wide && <button onClick={() => camera.current?.click()}><Icon name="camera" />{files.length && !pending ? 'Next page' : 'Photo'}</button>}
      {canJoin && <button onClick={() => setLong(true)}><Icon name="join" />
        {files.length === 1 ? 'More of this page' : files.length ? 'One long page' : 'Long page'}
      </button>}
      <button onClick={() => picker.current?.click()}><Icon name="paper" />PDF or photos</button>
      {!!files.length && <button class="main" disabled={pending || tooLarge} onClick={() => upload(files, starts)}><Icon name="check" />Add</button>}
    </div>}
  </Dialog>;
}
