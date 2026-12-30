import { useEffect, useRef, useState } from 'preact/hooks';
import { useDismiss } from '@aislop/frontend/dialog';
import { fail, traceJson, useLab } from './lab.js';

function Dialog({ scans, close }: { scans: boolean; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useDismiss(close);
  const [whole, setWhole] = useState(scans);
  const [mask, setMask] = useState(true);
  const [text, setText] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => dialog.current?.showModal(), []);
  useEffect(() => {
    setText(traceJson(whole, mask));
    setCopied(false);
  }, [whole, mask]);
  const download = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    link.download = 'stripes-trace.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  const copy = () => navigator.clipboard.writeText(text).then(() => setCopied(true), fail);
  return <dialog ref={dialog} class="trace-dialog" aria-label="Trace" {...dismiss}>
    <h2>Trace</h2>
    <label class="tick"><input type="checkbox" checked={whole} onChange={event => setWhole(event.currentTarget.checked)} />Scans and captured pictures</label>
    <label class="tick"><input type="checkbox" checked={mask} onChange={event => setMask(event.currentTarget.checked)} />Mask serial number and own Bluetooth address</label>
    {whole && <p class="caution">Holds everything that was scanned, pictures included</p>}
    <pre tabIndex={0}>{text.length > 20000 ? `${text.slice(0, 20000)}\n…` : text}</pre>
    <div class="actions end">
      <button onClick={close}>Close</button>
      <button onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>
      <button class="main" onClick={download}>Download</button>
    </div>
  </dialog>;
}

/** All reports and what the probe found. `scans` starts with what was scanned included, which a capture that failed needs.
 * `always` shows it before any connection. */
export function TraceButton({ scans = false, always = false }: { scans?: boolean; always?: boolean }) {
  const { traced } = useLab();
  const [open, setOpen] = useState(false);
  if (!traced && !always) return null;
  return <>
    <button onClick={() => setOpen(true)}>Trace</button>
    {open && <Dialog scans={scans} close={() => setOpen(false)} />}
  </>;
}
