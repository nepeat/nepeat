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

export function Scan({ close, upload, files, set, wide }: {
  close: () => void; upload: (files: File[]) => void; files: File[]; set: (files: File[]) => void; wide: boolean;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const add = (input: HTMLInputElement) => {
    set([...files, ...Array.from(input.files ?? [])]);
    input.value = '';
  };
  return <Dialog title={wide ? 'Add' : 'Scan'} close={close} look="scan">
    <input hidden type="file" accept="image/jpeg,image/png" capture="environment" ref={camera} onChange={e => add(e.currentTarget)} />
    <input hidden type="file" accept="image/jpeg,image/png,application/pdf" multiple ref={picker} onChange={e => add(e.currentTarget)} />
    <ul class="rows">{files.map((file, i) => <li class="row" key={i}>
      <Preview file={file} /><span class="row-main">{file.name}</span>
      <button aria-label={`Remove ${file.name}`} onClick={() => set(files.filter((_, n) => n !== i))}><Icon name="close" /></button>
    </li>)}</ul>
    <div class="answers">
      {!wide && <button onClick={() => camera.current?.click()}><Icon name="camera" />{files.length ? 'Next page' : 'Photo'}</button>}
      <button onClick={() => picker.current?.click()}><Icon name="paper" />PDF or photos</button>
      {!!files.length && <button class="main" onClick={() => upload(files)}><Icon name="check" />Add</button>}
    </div>
  </Dialog>;
}
