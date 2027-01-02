import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Actions, Panel } from '@aislop/frontend/parts';
import { ASKS_AGAIN, connectPictures, cradle, fail, lab, remember, session, useLab } from '../client/lab.js';
import { TraceButton } from '../client/trace.js';
import { Refused, Silent, type Scanner } from '../protocol/types.js';
import { Camera, LIGHTS } from './camera.js';
import type { PhotoState } from './photo.js';
import { frame as stage, large, PictureView } from './view.js';

type Mode = 'barcode' | 'video';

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

function words({ ready, taking, receiving }: PhotoState): string {
  if (receiving) return `Picture arriving… ${Math.round(receiving.got / receiving.of * 100)}%`;
  if (!ready) return 'Waiting for the scanner. Press its button to wake it.';
  if (taking) return 'Hold still…';
  return 'Ready. Press the button on the scanner.';
}

export function CameraPanel() {
  const { scanner, attributes, pictures, askPictures } = useLab();
  const [, refresh] = useState(0);
  const camera = useMemo(() => {
    const { trace } = session();
    return scanner && new Camera(scanner, { behindCradle: cradle, changed: () => refresh(count => count + 1), note: line => trace.note(line) });
  }, [scanner]);
  const [chosen, setChosen] = useState<Mode>('barcode');
  const [aim, setAim] = useState(false);
  const [held, setHeld] = useState(false);
  const [problem, setProblem] = useState<string>();
  const holding = useRef(false);
  const photo = camera?.photo.snapshot();
  const mode = photo?.on ? 'image' : chosen;
  const rate = useFrameRate(scanner, mode === 'video');
  const control = !!scanner?.can.control;
  const manage = !!scanner?.can.manage;
  const lit = LIGHTS.some(id => attributes.get(id)?.value === 1);
  const frame = mode === 'video' ? pictures.find(picture => picture.mode === 'video') : undefined;
  const alert = problem ?? photo?.message;

  const report = (error: unknown) => { if (lab().scanner === scanner) fail(error); };

  useEffect(() => {
    setChosen('barcode');
    setAim(false);
    setHeld(false);
    setProblem(undefined);
    holding.current = false;
    if (!scanner || !camera) return;
    if (scanner.can.manage) scanner.getAttributes(LIGHTS).then(found => remember(found.values()), report);
    const stop = scanner.on('notice', ({ notice }) => {
      if (notice === 'barcode-mode') setChosen('barcode');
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
    setProblem(undefined);
    try {
      await step();
    } catch (error) {
      setChosen('barcode');
      setAim(false);
      if (error instanceof Refused && error.status === 3) setProblem('This model sends no pictures');
      else if (error instanceof Silent) setProblem(cradle() ? 'The scanner does not answer through the cradle' : 'The scanner does not answer');
      else report(error);
    }
  }

  const choose = (next: Mode) => act(async () => {
    await camera!.photo.leave();
    await camera!.mode(next);
    setChosen(next);
  });

  const imageMode = () => act(async () => {
    if (camera!.photo.active) return;
    // First, as Chrome asks only right after a click.
    if (scanner!.protocol === 'snapi' && !scanner!.can.pictures) await connectPictures();
    if (scanner!.protocol === 'snapi' && !scanner!.can.pictures) return setProblem('The picture interface is closed');
    if (chosen === 'video') await camera!.mode('barcode');
    if (aim) await camera!.aim(false);
    setChosen('barcode');
    setAim(false);
    await camera!.photo.enter();
  });

  function press(on: boolean): void {
    if (holding.current === on || !camera) return;
    holding.current = on;
    setHeld(on);
    void act(() => camera.trigger(on));
  }

  return <Panel>
    <Actions>
      <button disabled={scanner?.protocol !== 'snapi' || scanner.can.pictures || !('usb' in navigator)} onClick={() => void connectPictures()}>
        {scanner?.can.pictures ? 'Picture interface open' : 'Open picture interface'}
      </button>
      <TraceButton scans />
      {askPictures && scanner && !scanner.can.pictures && <small>{ASKS_AGAIN}</small>}
    </Actions>
    <Actions role="group" aria-label="Mode">
      <button aria-pressed={mode === 'barcode'} disabled={!control || held} onClick={() => void choose('barcode')}>Barcode</button>
      <button aria-pressed={mode === 'image'} disabled={!control || held} onClick={() => void imageMode()}>Image</button>
      {!cradle() && <button aria-pressed={mode === 'video'} disabled={!control || held} onClick={() => void choose('video')}>Video</button>}
    </Actions>
    <Actions>
      <button aria-pressed={aim} disabled={!control || held || mode === 'image'} onClick={() => void act(async () => { await camera!.aim(!aim); setAim(!aim); })}>Aim</button>
      {!cradle() && <button aria-pressed={lit} disabled={!manage || held}
        onClick={() => void act(async () => { await camera!.light(!lit); remember((await scanner!.getAttributes(LIGHTS)).values()); })}>Light</button>}
      <button class="touch-none select-none [-webkit-touch-callout:none]" aria-pressed={held} disabled={!control || mode === 'image'}
        onPointerDown={event => { if (event.button === 0) { event.currentTarget.setPointerCapture(event.pointerId); press(true); } }}
        onPointerUp={() => press(false)} onPointerCancel={() => press(false)} onLostPointerCapture={() => press(false)}
        onKeyDown={event => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); if (!event.repeat) press(true); } }}
        onKeyUp={event => { if (event.key === ' ' || event.key === 'Enter') press(false); }}
        onBlur={() => press(false)} onContextMenu={event => event.preventDefault()}>Hold trigger</button>
      <button class="main" disabled={!photo?.ready || photo.taking} onClick={() => void camera!.photo.take()}>Take picture</button>
    </Actions>
    {/* Below the buttons, so that none of them moves away from under a finger that holds it. */}
    {alert && <p class="font-semibold text-warn" role="alert">{alert}</p>}
    {photo?.on && <p role="status" class="font-semibold">{words(photo)}</p>}
    {photo?.on && !scanner?.can.pictures && scanner?.protocol === 'snapi' && <p class="text-warn">The picture interface is closed</p>}
    {mode === 'video' && <figure class={large}>
      <div class={stage}>{frame && <PictureView picture={frame} label="View finder" />}</div>
      <figcaption><span>{rate.toFixed(rate < 10 ? 1 : 0)} fps</span></figcaption>
    </figure>}
  </Panel>;
}
