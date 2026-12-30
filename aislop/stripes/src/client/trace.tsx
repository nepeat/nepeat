import { useEffect, useState } from 'preact/hooks';
import { Actions, Check, Dialog } from '@aislop/frontend/parts';
import { fail, traceJson, useLab } from './lab.js';

function Trace({ scans, close }: { scans: boolean; close: () => void }) {
  const [whole, setWhole] = useState(scans);
  const [mask, setMask] = useState(true);
  const [text, setText] = useState('');
  const [copied, setCopied] = useState(false);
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
  return <Dialog label="Trace" width="w-[min(48rem,100vw-2rem)]" close={close}>
    <h2>Trace</h2>
    <Check checked={whole} onChange={setWhole}>Scans and captured pictures</Check>
    <Check checked={mask} onChange={setMask}>Mask serial number and own Bluetooth address</Check>
    {whole && <p class="font-semibold text-warn">Holds everything that was scanned, pictures included</p>}
    <pre tabIndex={0} class="m-0 max-h-[45vh] overflow-auto rounded-md bg-ground p-3 wrap-anywhere whitespace-pre-wrap">{text.length > 20000 ? `${text.slice(0, 20000)}\n…` : text}</pre>
    <Actions class="justify-end">
      <button onClick={close}>Close</button>
      <button onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>
      <button class="main" onClick={download}>Download</button>
    </Actions>
  </Dialog>;
}

/** All reports and what the probe found. `scans` starts with what was scanned included, which a capture that failed needs.
 * `always` shows it before any connection. */
export function TraceButton({ scans = false, always = false }: { scans?: boolean; always?: boolean }) {
  const { traced } = useLab();
  const [open, setOpen] = useState(false);
  if (!traced && !always) return null;
  return <>
    <button onClick={() => setOpen(true)}>Trace</button>
    {open && <Trace scans={scans} close={() => setOpen(false)} />}
  </>;
}
