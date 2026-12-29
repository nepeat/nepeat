import { useEffect, useRef, useState } from 'preact/hooks';
import { Dialog } from './ui.js';
import { Icon } from './icons.js';

function Preview({ file }: { file: File }) {
  const [src, set] = useState<string>();
  useEffect(() => {
    if (!file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => set(String(reader.result));
    reader.readAsDataURL(file);
    return () => reader.abort();
  }, [file]);
  return src ? <img src={src} alt="" /> : <Icon name="paper" />;
}

export function Scan({ close, upload, files, set, wide, error }: {
  close: () => void; error?: string; upload: (files: File[]) => void; files: File[]; set: (files: File[]) => void; wide: boolean;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [leaving, setLeaving] = useState(false);
  const add = (input: HTMLInputElement) => {
    set([...files, ...Array.from(input.files ?? [])]);
    input.value = '';
  };
  return <Dialog title={wide ? 'Add' : 'Scan'} close={() => files.length ? setLeaving(!leaving) : close()} look="scan">
    <input hidden type="file" accept="image/jpeg,image/png" capture="environment" ref={camera} onChange={e => add(e.currentTarget)} />
    <input hidden type="file" accept="image/jpeg,image/png,application/pdf" multiple ref={picker} onChange={e => add(e.currentTarget)} />
    <ul class="rows">{files.map((file, i) => <li class="row" key={i}>
      <Preview file={file} /><span class="row-main">{file.name}</span>
      <button aria-label={`Remove ${file.name}`} onClick={() => set(files.filter((_, n) => n !== i))}><Icon name="close" /></button>
    </li>)}</ul>
    {error && <p role="alert">{error}</p>}
    {leaving ? <div class="answers" role="group" aria-label="Discard">
      <button onClick={() => setLeaving(false)}>Keep</button>
      <button class="primary" onClick={close}>Discard {files.length === 1 ? '1 file' : `${files.length} files`}</button>
    </div> : <div class="answers">
      {!wide && <button onClick={() => camera.current?.click()}><Icon name="camera" />{files.length ? 'Next page' : 'Photo'}</button>}
      <button onClick={() => picker.current?.click()}><Icon name="paper" />PDF or photos</button>
      {!!files.length && <button class="main" onClick={() => upload(files)}><Icon name="check" />Add</button>}
    </div>}
  </Dialog>;
}
