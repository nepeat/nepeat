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

function words({ way, aiming, taking, receiving }: PhotoState): string {
  if (receiving) return `Picture arriving… ${Math.round(receiving.got / receiving.of * 100)}%`;
  if (taking) return 'Hold still…';
  if (aiming) return 'Let go to take the picture';
  return way === 'image' ? 'Pull the trigger to take a picture' : 'Hold the trigger to aim, let go to take the picture';
}

/** `film` is told when there is something to see of a hold in photo mode. */
export function CameraPanel({ film }: { film: (on: boolean) => void }) {
  const { scanner, attributes, pictures, askPictures } = useLab();
  const [, refresh] = useState(0);
  const camera = useMemo(() => {
    const { trace } = session();
    return scanner && new Camera(scanner, { changed: () => refresh(count => count + 1), note: line => trace.note(line) });
  }, [scanner]);
  const [chosen, setChosen] = useState<Mode>('barcode');
  const [aim, setAim] = useState(false);
  const [held, setHeld] = useState<'trigger' | 'picture'>();
  const [problem, setProblem] = useState<string>();
  const holding = useRef(false);
  const pressing = useRef(false);
  const entered = useRef(Promise.resolve());
  const photo = camera?.photo.snapshot();
  const mode = photo?.way ? 'photo' : chosen;
  const rate = useFrameRate(scanner, mode === 'video');
  const control = !!scanner?.can.control;
  const manage = !!scanner?.can.manage;
  const lit = LIGHTS.some(id => attributes.get(id)?.value === 1);
  const frame = mode === 'video' ? pictures.find(picture => picture.mode === 'video') : undefined;
  const seeing = !!photo?.seeing;
  const alert = problem ?? photo?.message;

  const report = (error: unknown) => { if (lab().scanner === scanner) fail(error); };

  useEffect(() => {
    setChosen('barcode');
    setAim(false);
    setHeld(undefined);
    setProblem(undefined);
    holding.current = false;
    pressing.current = false;
    if (!scanner || !camera) return;
    if (scanner.can.manage) scanner.getAttributes(LIGHTS).then(found => remember(found.values()), report);
    const stop = scanner.on('notice', ({ notice }) => {
      if (notice === 'barcode-mode') setChosen('barcode');
    });
    const leave = () => void camera.release().catch(report);
    const hide = () => { if (document.hidden) void camera.photo.leave().catch(report); };
    addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', hide);
    return () => {
      stop();
      removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', hide);
      leave();
    };
  }, [scanner, camera]);

  useEffect(() => {
    film(seeing);
    return () => film(false);
  }, [seeing]);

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

  const photoMode = () => act(async () => {
    if (camera!.photo.active) return;
    if (chosen === 'video') await camera!.mode('barcode');
    if (aim) await camera!.aim(false);
    setChosen('barcode');
    setAim(false);
    await camera!.photo.enter();
  });

  function press(on: boolean): void {
    if (holding.current === on || !camera) return;
    holding.current = on;
    setHeld(on ? 'trigger' : undefined);
    void act(() => camera.trigger(on));
  }

  function down(): void {
    if (pressing.current || !camera || camera.photo.taking) return;
    pressing.current = true;
    setHeld('picture');
    entered.current = photoMode().then(() => pressing.current ? camera.photo.hold() : undefined);
  }

  function up(take: boolean): void {
    if (!pressing.current || !camera) return;
    pressing.current = false;
    setHeld(undefined);
    void entered.current.then(() => camera.photo.letGo(take));
  }

  const inside = ({ clientX, clientY, currentTarget }: { clientX: number; clientY: number; currentTarget: Element }) => {
    const { left, right, top, bottom } = currentTarget.getBoundingClientRect();
    return clientX >= left && clientX <= right && clientY >= top && clientY <= bottom;
  };

  return <Panel>
    <Actions>
      <button disabled={scanner?.protocol !== 'snapi' || scanner.can.pictures || !('usb' in navigator)} onClick={() => void connectPictures()}>
        {scanner?.can.pictures ? 'Picture interface open' : 'Open picture interface'}
      </button>
      <TraceButton scans />
      {askPictures && scanner && !scanner.can.pictures && <small>{ASKS_AGAIN}</small>}
    </Actions>
    <Actions role="group" aria-label="Mode">
      <button aria-pressed={mode === 'barcode'} disabled={!control || !!held} onClick={() => void choose('barcode')}>Barcode</button>
      <button aria-pressed={mode === 'photo'} disabled={!control || !!held} onClick={() => void photoMode()}>Photo</button>
      <button aria-pressed={mode === 'video'} disabled={!control || !!held} onClick={() => void choose('video')}>Video</button>
    </Actions>
    <Actions>
      <button aria-pressed={aim} disabled={!control || !!held || mode === 'photo'} onClick={() => void act(async () => { await camera!.aim(!aim); setAim(!aim); })}>Aim</button>
      <button aria-pressed={lit} disabled={!manage || !!held}
        onClick={() => void act(async () => { await camera!.light(!lit); remember((await scanner!.getAttributes(LIGHTS)).values()); })}>Light</button>
      <button class="touch-none select-none [-webkit-touch-callout:none]" aria-pressed={held === 'trigger'} disabled={!control || held === 'picture' || mode === 'photo'}
        onPointerDown={event => { if (event.button === 0) { event.currentTarget.setPointerCapture(event.pointerId); press(true); } }}
        onPointerUp={() => press(false)} onPointerCancel={() => press(false)} onLostPointerCapture={() => press(false)}
        onKeyDown={event => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); if (!event.repeat) press(true); } }}
        onKeyUp={event => { if (event.key === ' ' || event.key === 'Enter') press(false); }}
        onBlur={() => press(false)} onContextMenu={event => event.preventDefault()}>Hold trigger</button>
      <button class="main touch-none select-none [-webkit-touch-callout:none]" aria-pressed={held === 'picture'} disabled={!control || held === 'trigger'}
        onPointerDown={event => { if (event.button === 0) { event.currentTarget.setPointerCapture(event.pointerId); down(); } }}
        onPointerUp={event => up(inside(event))} onPointerCancel={() => up(false)} onLostPointerCapture={() => up(false)}
        onKeyDown={event => {
          if (event.key === 'Escape') up(false);
          if (event.key !== ' ' && event.key !== 'Enter') return;
          event.preventDefault();
          if (!event.repeat) down();
        }}
        onKeyUp={event => { if (event.key === ' ' || event.key === 'Enter') up(true); }}
        onBlur={() => up(false)} onContextMenu={event => event.preventDefault()}>Take picture</button>
    </Actions>
    {/* Below the buttons, so that none of them moves away from under a finger that holds it. */}
    {alert && <p class="font-semibold text-warn" role="alert">{alert}{!photo?.way && <>. Use the <a href="#imager/box">capture box</a>.</>}</p>}
    {photo?.way && <p role="status" class="font-semibold">{words(photo)}</p>}
    {photo?.way && !scanner?.can.pictures && scanner?.protocol === 'snapi' && <p class="text-warn">The picture interface is closed</p>}
    {photo?.way && !photo.noticed && cradle() && <p class="text-warn">Only the cradle has answered so far</p>}
    {mode === 'video' && <figure class={large}>
      <div class={stage}>{frame && <PictureView picture={frame} label="View finder" />}</div>
      <figcaption><span>{rate.toFixed(rate < 10 ? 1 : 0)} fps</span></figcaption>
    </figure>}
  </Panel>;
}
