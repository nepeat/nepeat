import { createPortal } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import { describeSize, LEAST_HEIGHT, MOST_HEIGHT, type Scan3d, type Size3d } from '../../shared/scan3d.js';
import { api, NoConnection } from '../api.js';
import { ask, Dialog, InPage, useContent } from '../dialog.js';
import { messageOf, useAction } from '../hooks.js';
import { Problem } from '../ui.js';
import { openShrinker, type Shrinker } from './shrinker.js';
import { CreditLine, Model } from './viewer.js';
import type { Posed, Tip } from './worker.js';

/** Many files have the wrong size, but one between a coin and a wardrobe is likely right. */
const likely = (height: number) => (height >= 0.01 && height <= 3 ? String(Number((height * 100).toFixed(1))) : '');

interface HeightProps {
  size: Size3d;
  busy: boolean;
  onHeight: (meters: number) => void;
  close: () => void;
}

export function ScanHeight({ size, busy, onHeight, close }: HeightProps) {
  const [text, setText] = useState(likely(size[1]));
  const [isWrong, setWrong] = useState(false);
  if (busy) return null;
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const meters = Number(text.trim().replace(',', '.') || Number.NaN) / 100;
        const isRight = meters >= LEAST_HEIGHT && meters <= MOST_HEIGHT;
        setWrong(!isRight);
        if (isRight) onHeight(meters);
      }}
    >
      <label class="field">
        <span>Height in cm</span>
        <input value={text} inputMode="decimal" autocomplete="off" enterkeyhint="done" onInput={(event) => setText(event.currentTarget.value)} />
        <small>In the file: {describeSize(size)}</small>
      </label>
      <Problem text={isWrong ? `Enter a height from ${LEAST_HEIGHT * 100} to ${MOST_HEIGHT * 100} cm` : undefined} />
      <div class="buttons sticky">
        <button type="button" onClick={close}>Cancel</button>
        <button type="submit" class="primary">Next</button>
      </div>
    </form>
  );
}

interface AddProps {
  product: number;
  name: string;
  read: () => Promise<Blob>;
  replaces?: string | undefined;
}
type Attempt = { scan: Blob; still: Blob; key: string };

function AddScan({ product, name, read, replaces, close, finish }: AddProps & { close: () => void; finish: () => void }) {
  const inPage = useContext(InPage);
  const shrinker = useRef<Shrinker>(undefined);
  const [step, setStep] = useState('Reading');
  const [failed, setFailed] = useState<string>();
  const [size, setSize] = useState<Size3d>();
  const [height, setHeight] = useState(0);
  const [posed, setPosed] = useState<Posed & { address: string }>();
  const [take, setTake] = useState<() => Promise<Blob>>();
  /** Sent again as it was when only the answer was lost, so that it is saved once. */
  const attempt = useRef<Attempt>(undefined);
  const work = useAction();
  const save = useAction();
  useContent({ isUnsaved: Boolean(size), isSending: save.busy });

  useEffect(() => {
    if (inPage) return;
    let isGone = false;
    const own = openShrinker((text) => { if (!isGone) setStep(text); });
    shrinker.current = own;
    void (async () => {
      try {
        const opened = await own.open(await read());
        if (!isGone) setSize(opened.size);
      } catch (error) {
        if (!isGone) setFailed(messageOf(error));
      }
    })();
    return () => {
      isGone = true;
      own.close();
    };
  }, [inPage]);
  useEffect(() => () => { if (posed) URL.revokeObjectURL(posed.address); }, [posed]);

  const pose = (meters: number, tip?: Tip) => work.run(async () => {
    setHeight(meters);
    const next = await shrinker.current!.pose({ height: meters, ...(tip && { tip }) });
    attempt.current = undefined;
    setPosed({ ...next, address: URL.createObjectURL(next.glb) });
  });
  const send = () => save.run(async () => {
    attempt.current ??= { scan: posed!.glb, still: await take!(), key: crypto.randomUUID() };
    const { scan, still, key } = attempt.current;
    try {
      await api.saveScan(product, { scan, still, replaces }, key);
    } catch (error) {
      if (!(error instanceof NoConnection)) attempt.current = undefined;
      throw error;
    }
    finish();
  });

  if (!posed) {
    return (
      <>
        <Problem text={failed ?? work.error} />
        {!failed && (work.busy || !size) && <p role="status">{step}…</p>}
        {size && <ScanHeight size={size} busy={work.busy} onHeight={(meters) => void pose(meters)} close={close} />}
        {(!size || work.busy) && <div class="buttons sticky"><button type="button" onClick={close}>Cancel</button></div>}
      </>
    );
  }
  const busy = work.busy || save.busy;
  return (
    <>
      <Model address={posed.address} name={name} onReady={(ready) => setTake(() => ready)} onTurn={() => { if (!save.busy) attempt.current = undefined; }} />
      <CreditLine credit={posed.credit} />
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={() => void pose(height, 'forward')}>Tip forward</button>
        <button type="button" disabled={busy} onClick={() => void pose(height, 'sideways')}>Tip sideways</button>
        <small class="ml-auto">{describeSize(posed.size)}</small>
      </div>
      <Problem text={work.error ?? save.error} reveal />
      <div class="buttons sticky">
        <button type="button" disabled={save.busy} onClick={close}>Cancel</button>
        <button type="button" class="primary" disabled={busy || !take} onClick={() => void send()}>{save.busy ? 'Saving…' : 'Save'}</button>
      </div>
    </>
  );
}

export function AddScanDialog({ onClose, ...rest }: AddProps & { onClose: () => void }) {
  return (
    <Dialog class="scan3d" title={rest.replaces ? 'Replace the 3D scan' : 'Add 3D scan'} focusNothing onClose={onClose}>
      {(close, finish) => <AddScan {...rest} close={close} finish={finish} />}
    </Dialog>
  );
}

export function useScanChoice(product: number) {
  const [chosen, setChosen] = useState<AddProps>();
  const choose = (file: File, name: string, replaces?: string) => setChosen({ product, name, read: () => Promise.resolve(file), replaces });
  const dialog = chosen && createPortal(<AddScanDialog {...chosen} onClose={() => setChosen(undefined)} />, document.body);
  return { choose, dialog };
}

/** Any file can be chosen, because iPhones do not know the type of a GLB. */
export function ChooseScan({ choose, name, scan }: { choose: ReturnType<typeof useScanChoice>['choose']; name: string; scan?: Scan3d | undefined }) {
  return (
    <label class={scan ? 'button link' : 'button'}>
      {scan ? 'Replace' : 'Add 3D scan'}
      <input
        type="file"
        aria-label={scan ? 'Replace the 3D scan' : 'Add 3D scan'}
        onChange={({ currentTarget }) => {
          const file = currentTarget.files?.[0];
          if (file) choose(file, name, scan?.id);
          currentTarget.value = '';
        }}
      />
    </label>
  );
}

export function RemoveScan({ product, scan }: { product: number; scan: Scan3d }) {
  const { busy, error, run } = useAction();
  const remove = async () => {
    if (await ask({ question: 'Remove the 3D scan?', yes: 'Remove' })) void run(() => api.removeScan(product, scan.id));
  };
  return (
    <>
      <button type="button" class="link" disabled={busy} aria-label="Remove the 3D scan" onClick={() => void remove()}>Remove</button>
      <Problem text={error} />
    </>
  );
}
