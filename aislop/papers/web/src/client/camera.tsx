import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Icon } from './icons.js';
import { Preview } from './preview.js';

/** The dark ground of the picture. */
export const stage = 'min-h-[8rem] flex-1 overflow-hidden rounded-md bg-[#111516] flat:col-start-1! flat:row-span-full flat:min-h-0';
/** Stands where the picture would be. */
export const instead = 'blocked grid h-full content-center justify-items-center gap-2 font-condensed text-xl leading-tight font-semibold wrap-anywhere text-[#edf1f1] [&>.icon]:size-[2.6rem]!';

async function cameraPhoto(track: MediaStreamTrack) {
  const camera = new ImageCapture(track);
  const settings = await camera.getPhotoCapabilities?.().catch(() => undefined);
  const imageWidth = settings?.imageWidth?.max;
  return imageWidth ? camera.takePhoto({ imageWidth }).catch(() => camera.takePhoto()) : camera.takePhoto();
}

/** A camera that went to the background never answers. */
const inTime = <T,>(photo: Promise<T>) => Promise.race([photo, new Promise<undefined>(resolve => setTimeout(resolve, 8000))]);

async function still(video: HTMLVideoElement) {
  const track = (video.srcObject as MediaStream).getVideoTracks()[0]!;
  if (typeof ImageCapture !== 'undefined') {
    const photo = await inTime(cameraPhoto(track)).catch(() => undefined);
    if (photo?.size && ['image/jpeg', 'image/png'].includes(photo.type)) return photo;
  }
  if (track.readyState === 'ended') throw new Error();
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  try {
    canvas.getContext('2d')!.drawImage(video, 0, 0);
    const photo = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', .98));
    if (!photo) throw new Error();
    return photo;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/**
 * The live picture with the shutter below. `native` opens the phone's own camera, which stands in when this one does not
 * start. While that is open this one is `paused`.
 */
export function Camera({ previous, take, native, paused, resume, busy, setBusy, full, left, right, children }: {
  previous?: File; take: (file: File) => void; native: () => void; paused: boolean; resume: () => void;
  busy: boolean; setBusy: (busy: boolean) => void; full: boolean;
  left: ComponentChildren; right: ComponentChildren; children: ComponentChildren;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [ratio, setRatio] = useState(0);
  const [blocked, block] = useState('');
  const [failed, fail] = useState(false);
  const [up, setUp] = useState(false);
  useEffect(() => {
    if (paused) return;
    const node = video.current!;
    let stream: MediaStream | undefined;
    let starts = 0;
    const end = (one?: MediaStream) => one?.getTracks().forEach(track => track.stop());
    function stop() {
      starts++;
      end(stream);
      stream = undefined;
      setRatio(0);
    }
    async function start() {
      stop();
      const turn = starts;
      try {
        const next = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 4032 }, height: { ideal: 3024 } },
        });
        if (turn !== starts) return end(next);
        stream = next;
        node.srcObject = stream;
        await node.play();
        if (turn === starts) block('');
      } catch (error) {
        if (turn !== starts) return;
        stop();
        block(error instanceof DOMException && error.name === 'NotAllowedError' ? 'Camera blocked' : 'No camera');
      }
    }
    const follow = () => {
      if (document.visibilityState === 'visible') void start();
      else stop();
    };
    follow();
    document.addEventListener('visibilitychange', follow);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', follow);
    };
  }, [paused]);
  async function shoot() {
    if (paused) return resume();
    if (blocked) return native();
    setBusy(true);
    fail(false);
    const node = video.current!;
    try {
      const photo = await still(node);
      take(new File([photo], `Photo-${Date.now()}.${photo.type === 'image/png' ? 'png' : 'jpg'}`, { type: photo.type }));
    } catch {
      fail(true);
    } finally {
      setBusy(false);
    }
  }
  const note = full ? '10 photos' : failed ? 'No photo taken' : '';
  return <>
    <div class={`${stage} relative grid place-items-center [container-type:size]`}>
      <div class="relative aspect-(--ratio) w-[min(100cqw,100cqh*var(--ratio))]" hidden={!!blocked} style={{ '--ratio': ratio || 1 }}>
        <video class="block size-full object-contain" playsInline muted ref={video} onResize={e => setRatio(e.currentTarget.videoWidth / e.currentTarget.videoHeight || 0)} />
        {previous && !!ratio && <div class={`overlap absolute inset-x-0 h-1/3 overflow-hidden border-0 border-dashed border-label [&>img]:absolute [&>img]:h-[300%] [&>img]:w-full [&>img]:object-cover [&>img]:opacity-50 ${up ?
          'reverse bottom-0 border-t-2 [&>img]:top-0 [&>img]:object-top' : 'top-0 border-b-2 [&>img]:bottom-0 [&>img]:object-bottom'}`}>
          <Preview file={previous} alt="Overlap with previous photo" />
          <button class={`absolute left-2 bg-on-label/80 px-2 text-base text-white ${up ? 'bottom-2' : 'top-2'}`} onClick={() => setUp(!up)} aria-label={up ? 'Move down the page' : 'Move up the page'}>
            <Icon name={up ? 'up' : 'down'} />Overlap
          </button>
        </div>}
      </div>
      {blocked && <p class={instead} role="status"><Icon name="camera" />{blocked}</p>}
      {note && <p class="absolute inset-x-4 bottom-4 rounded-md bg-ground px-4 py-3 font-semibold text-bad" role="alert">{note}</p>}
    </div>
    {children}
    <div class="grid grid-cols-[1fr_auto_1fr] items-center gap-3 *:min-w-0 *:gap-1 *:px-1 *:text-base *:whitespace-nowrap flat:grid-cols-2 flat:self-end">
      {left}
      <button class="main size-[4rem] rounded-full flat:-order-1 flat:col-span-full flat:justify-self-center [&>.icon]:size-[1.9rem]!" aria-label="Take photo" disabled={busy || full || !ratio && !blocked && !paused} onClick={shoot}><Icon name="camera" /></button>
      {right}
    </div>
  </>;
}
