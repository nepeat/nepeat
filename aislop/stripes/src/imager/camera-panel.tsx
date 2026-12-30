import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Actions, Panel } from '@aislop/frontend/parts';
import { ASKS_AGAIN, connectPictures, fail, lab, remember, useLab } from '../client/lab.js';
import { Refused, type Mode, type Scanner } from '../protocol/types.js';
import { Camera, LIGHTS } from './camera.js';
import { frame as stage, large, PictureView } from './view.js';

const MODES: Mode[] = ['barcode', 'image', 'video'];
const NAMES: Record<Mode, string> = { barcode: 'Barcode', image: 'Image', video: 'Video' };

function useFrameRate(scanner: Scanner | undefined, running: boolean): number {
  const [rate, setRate] = useState(0);
  useEffect(() => {
    if (!scanner || !running) return;
    let frames: number[] = [];
    const stop = scanner.on('picture', picture => { if (picture.mode === 'video') frames.push(performance.now()); });
    const timer = setInterval(() => {
      const since = performance.now() - 2000;
      frames = frames.filter(at => at > since);
      setRate(frames.length / 2);
    }, 500);
    return () => {
      stop();
      clearInterval(timer);
      setRate(0);
    };
  }, [scanner, running]);
  return rate;
}

export function CameraPanel() {
  const { scanner, attributes, pictures, askPictures } = useLab();
  const camera = useMemo(() => scanner && new Camera(scanner), [scanner]);
  const [mode, setMode] = useState<Mode>('barcode');
  const [aim, setAim] = useState(false);
  const [held, setHeld] = useState(false);
  const [taking, setTaking] = useState(false);
  const [refused, setRefused] = useState(false);
  const holding = useRef(false);
  const rate = useFrameRate(scanner, mode === 'video');
  const control = !!scanner?.can.control;
  const manage = !!scanner?.can.manage;
  const lit = LIGHTS.some(id => attributes.get(id)?.value === 1);
  const frame = mode === 'video' ? pictures.find(picture => picture.mode === 'video') : undefined;

  const report = (error: unknown) => { if (lab().scanner === scanner) fail(error); };

  useEffect(() => {
    setMode('barcode');
    setAim(false);
    setHeld(false);
    setTaking(false);
    setRefused(false);
    holding.current = false;
    if (!scanner || !camera) return;
    if (scanner.can.manage) scanner.getAttributes(LIGHTS).then(found => remember(found.values()), report);
    const stop = scanner.on('notice', ({ notice }) => {
      if (notice === 'barcode-mode') setMode('barcode');
    });
    const leave = () => void camera.release().catch(report);
    addEventListener('pagehide', leave);
    return () => {
      stop();
      removeEventListener('pagehide', leave);
      leave();
    };
  }, [scanner, camera]);

  /** A step that failed has already put the scanner back. */
  async function act(step: () => Promise<unknown>): Promise<void> {
    try {
      await step();
    } catch (error) {
      setMode('barcode');
      setAim(false);
      if (error instanceof Refused && error.status === 3) setRefused(true);
      else report(error);
    }
  }

  function press(on: boolean): void {
    if (holding.current === on || !camera) return;
    holding.current = on;
    setHeld(on);
    void act(() => camera.trigger(on));
  }

  async function take(): Promise<void> {
    setTaking(true);
    setAim(false);
    setMode('image');
    await act(() => camera!.take());
    setMode('barcode');
    setTaking(false);
  }

  return <Panel>
    <Actions>
      <button disabled={scanner?.protocol !== 'snapi' || scanner.can.pictures || !('usb' in navigator)} onClick={() => void connectPictures()}>
        {scanner?.can.pictures ? 'Picture interface open' : 'Open picture interface'}
      </button>
      {askPictures && scanner && !scanner.can.pictures && <small>{ASKS_AGAIN}</small>}
    </Actions>
    {refused && <p class="font-semibold text-warn" role="alert">This model sends no pictures. Use the <a href="#imager/box">capture box</a>.</p>}
    <Actions role="group" aria-label="Mode">
      {MODES.map(one => <button key={one} aria-pressed={mode === one} disabled={!control || taking}
        onClick={() => void act(async () => { await camera!.mode(one); setMode(one); })}>{NAMES[one]}</button>)}
    </Actions>
    <Actions>
      <button aria-pressed={aim} disabled={!control || taking} onClick={() => void act(async () => { await camera!.aim(!aim); setAim(!aim); })}>Aim</button>
      <button aria-pressed={lit} disabled={!manage || taking}
        onClick={() => void act(async () => { await camera!.light(!lit); remember((await scanner!.getAttributes(LIGHTS)).values()); })}>Light</button>
      <button class="touch-none select-none [-webkit-touch-callout:none]" aria-pressed={held} disabled={!control || taking}
        onPointerDown={event => { if (event.button === 0) { event.currentTarget.setPointerCapture(event.pointerId); press(true); } }}
        onPointerUp={() => press(false)} onPointerCancel={() => press(false)} onLostPointerCapture={() => press(false)}
        onKeyDown={event => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); if (!event.repeat) press(true); } }}
        onKeyUp={event => { if (event.key === ' ' || event.key === 'Enter') press(false); }}
        onBlur={() => press(false)} onContextMenu={event => event.preventDefault()}>Hold trigger</button>
      <button class="main" disabled={!control || !scanner.can.pictures || taking} onClick={() => void take()}>Take picture</button>
    </Actions>
    {mode === 'video' && <figure class={large}>
      <div class={stage}>{frame && <PictureView picture={frame} label="View finder" />}</div>
      <figcaption><span>{rate.toFixed(rate < 10 ? 1 : 0)} fps</span></figcaption>
    </figure>}
  </Panel>;
}
