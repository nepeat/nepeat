import { createPortal, Fragment, type ComponentChildren } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import { describeSize, STILL_SIDE, type Credit, type Scan3d } from '../../shared/scan3d.js';
import { Dialog, InPage } from '../dialog.js';
import { Icon } from '../icons.js';
import { Problem } from '../ui.js';
import decoder from './decoder.js?worker&url';
import './scan3d.css';

/** What is used of the viewer from Google. */
interface ModelViewer extends HTMLElement {
  src: string;
  toBlob: (options: { mimeType: string }) => Promise<Blob>;
}
interface Viewers {
  ModelViewerElement: { meshoptDecoderLocation: string; minimumRenderScale: number; modelCacheSize: number };
}

async function loadViewer() {
  // @ts-expect-error The types of this file need those of three, which the app does not have.
  const { ModelViewerElement } = (await import('@google/model-viewer/dist/model-viewer.min.js')) as Viewers;
  ModelViewerElement.meshoptDecoderLocation = decoder;
  // At a lower scale, which it takes on a slow device, toBlob() cuts off a part of the picture.
  ModelViewerElement.minimumRenderScale = 1;
  ModelViewerElement.modelCacheSize = 0;
}

const SETTINGS = {
  'camera-controls': '', 'touch-action': 'none', 'interaction-prompt': 'none', 'shadow-intensity': '1',
  'ar': '', 'ar-modes': 'webxr quick-look', 'camera-orbit': '-25deg 72deg auto', 'loading': 'eager',
};

/** Cuts away what is empty around it, so that it is as large as it can be where it is shown small. */
async function cutOut(shot: Blob): Promise<Blob> {
  const { toWebP } = await import('./webp.js');
  const picture = await createImageBitmap(shot);
  const { width, height } = picture;
  const whole = new OffscreenCanvas(width, height);
  const pen = whole.getContext('2d', { willReadFrequently: true })!;
  pen.drawImage(picture, 0, 0);
  const { data } = pen.getImageData(0, 0, width, height);
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let at = 3, pixel = 0; at < data.length; at += 4, pixel++) {
    if (data[at]! < 8) continue;
    const x = pixel % width;
    const y = (pixel - x) / width;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = y;
  }
  if (right < 0) throw new Error('The scan is not in the picture. Turn it back first.');
  const [wide, high] = [right - left + 1, bottom - top + 1];
  const scale = Math.min(1, STILL_SIDE / Math.max(wide, high));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(wide * scale)), Math.max(1, Math.round(high * scale)));
  canvas.getContext('2d')!.drawImage(picture, left, top, wide, high, 0, 0, canvas.width, canvas.height);
  picture.close();
  return toWebP(canvas, 85);
}

interface ModelProps {
  address: string;
  name: string;
  /** The address of its picture, to look at until it is there. */
  still?: string;
  /** Tells how to take a picture of what is shown, once it is there, and nothing while it is not. */
  onReady?: (take: (() => Promise<Blob>) | undefined) => void;
  /** A finger or the mouse has turned it. */
  onTurn?: () => void;
}

/** The scan itself, to turn and zoom. */
export function Model({ address, name, still, onReady, onTurn }: ModelProps) {
  const stage = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');
  const tell = useRef({ onReady, onTurn });
  tell.current = { onReady, onTurn };
  const inPage = useContext(InPage);

  useEffect(() => {
    if (inPage) return;
    let viewer: ModelViewer | undefined;
    let isGone = false;
    setState('loading');
    loadViewer().then(() => {
      if (isGone) return;
      viewer = document.createElement('model-viewer') as ModelViewer;
      for (const [key, value] of Object.entries(SETTINGS)) viewer.setAttribute(key, value);
      viewer.setAttribute('alt', name);
      viewer.className = 'size-full [--poster-color:transparent] [--progress-bar-color:transparent]';
      const button = Object.assign(document.createElement('button'), { type: 'button', slot: 'ar-button', className: 'button absolute right-3 bottom-3', textContent: 'View in AR' });
      viewer.append(button);
      const shown = viewer;
      viewer.addEventListener('load', () => {
        setState('shown');
        tell.current.onReady?.(async () => cutOut(await shown.toBlob({ mimeType: 'image/png' })));
      });
      viewer.addEventListener('error', (event) => {
        if ((event as unknown as CustomEvent<{ type?: string }>).detail?.type === 'loadfailure') setState('failed');
      });
      viewer.addEventListener('camera-change', (event) => {
        if ((event as CustomEvent<{ source?: string }>).detail?.source === 'user-interaction') tell.current.onTurn?.();
      });
      viewer.src = address;
      stage.current!.append(viewer);
    }).catch(() => {
      if (!isGone) setState('failed');
    });
    return () => {
      isGone = true;
      tell.current.onReady?.(undefined);
      viewer?.remove();
    };
  }, [address, inPage]);

  return (
    <>
      <div ref={stage} class="scan3d-stage relative mt-3 grid flex-[1_0_11rem] place-items-center overflow-hidden rounded-md bg-surface text-quiet *:[grid-area:1/1]">
        {state === 'loading' && still && <img class="max-h-full max-w-full p-6 opacity-60" src={still} alt="" />}
        {state === 'loading' && <p class={still && 'self-end'} role="status">Loading…</p>}
      </div>
      <Problem text={state === 'failed' ? 'This 3D scan could not be shown. Try again.' : undefined} />
    </>
  );
}

/** "Name (https://…)" is how some sites write a name with its address. The file can say anything, so only web addresses become links. */
function Linked({ text, address }: { text: string; address?: string | undefined }) {
  const [, name = text, own] = /^(.*?)\s*\((https?:\/\/[^\s)]+)\)$/.exec(text) ?? [];
  const url = address ?? own;
  if (!url || !/^https?:\/\//i.test(url) || !URL.canParse(url)) return <>{name}</>;
  return <a href={url} target="_blank" rel="noopener noreferrer">{name || url}</a>;
}

/** Who made it, where it is from and that it was changed, which is what licenses such as CC BY ask for. */
export function CreditLine({ credit }: { credit: Credit }) {
  const { title, author, license, source, copyright } = credit;
  const parts: ComponentChildren[] = [];
  if (title || source) parts.push(<Linked text={title ?? 'Source'} address={source} />);
  if (author) parts.push(<>by <Linked text={author} /></>);
  if (copyright) parts.push(<Linked text={copyright} />);
  if (license) parts.push(<Linked text={license} />);
  if (!parts.length) return null;
  return (
    <p class="mb-0 text-sm text-quiet">
      {parts.map((part, at) => <Fragment key={at}>{at > 0 && ' · '}{part}</Fragment>)} · made smaller
    </p>
  );
}

export function ScanDialog({ name, scan, onClose }: { name: string; scan: Scan3d; onClose: () => void }) {
  return (
    <Dialog class="scan3d" title={name} action={<small class="flex-none">{describeSize(scan.size)}</small>} focusNothing onClose={onClose}>
      {(close) => (
        <>
          <Model address={`/files/${scan.id}`} name={name} still={`/files/${scan.still}`} />
          <CreditLine credit={scan.credit} />
          <div class="buttons sticky">
            <button type="button" onClick={close}>Close</button>
          </div>
        </>
      )}
    </Dialog>
  );
}

/** The picture of a scan among photos. A tap opens the scan. */
export function ScanTile({ name, scan, children }: { name: string; scan: Scan3d; children?: ComponentChildren }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <li>
      <button type="button" class="relative block aspect-square min-h-0 w-full overflow-hidden p-0 [&>.icon]:absolute [&>.icon]:right-2 [&>.icon]:bottom-2 [&>.icon]:size-8 [&>.icon]:rounded-sm [&>.icon]:bg-ground [&>.icon]:p-1" aria-haspopup="dialog" aria-label={`3D scan of ${name}`} onClick={() => setOpen(true)}>
        <img class="h-full object-contain! p-2" src={`/files/${scan.still}`} alt="" loading="lazy" />
        <Icon name="cube" />
      </button>
      {children}
      {isOpen && createPortal(<ScanDialog name={name} scan={scan} onClose={() => setOpen(false)} />, document.body)}
    </li>
  );
}
