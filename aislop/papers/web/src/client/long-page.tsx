import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { uploadIsTooLarge } from './api.js';
import { Icon } from './icons.js';
import { Dialog } from './ui.js';
import './long-page.css';

export function Preview({ file, alt = '' }: { file: File; alt?: string }) {
  const [src, set] = useState<string>();
  useEffect(() => {
    if (!file.type.startsWith('image/')) return set(undefined);
    const url = URL.createObjectURL(file);
    set(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return src ? <img src={src} alt={alt} /> : <Icon name="paper" />;
}

async function cameraPhoto(track: MediaStreamTrack) {
  const camera = new ImageCapture(track);
  const settings = await camera.getPhotoCapabilities?.().catch(() => undefined);
  const imageWidth = settings?.imageWidth?.max;
  return imageWidth ? camera.takePhoto({ imageWidth }).catch(() => camera.takePhoto()) : camera.takePhoto();
}

async function still(video: HTMLVideoElement) {
  if (typeof ImageCapture !== 'undefined') {
    const track = (video.srcObject as MediaStream).getVideoTracks()[0]!;
    const photo = await cameraPhoto(track).catch(() => undefined);
    if (photo?.size && ['image/jpeg', 'image/png'].includes(photo.type)) return photo;
  }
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

function Camera({ previous, take, choose, native }: {
  previous?: File; take: (file: File) => void; choose: () => void; native?: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [ratio, setRatio] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [up, setUp] = useState(false);
  useEffect(() => {
    const node = video.current!;
    let stream: MediaStream | undefined;
    const stop = () => stream?.getTracks().forEach(track => track.stop());
    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 4032 }, height: { ideal: 3024 } },
        });
        if (!node.isConnected) return stop();
        node.srcObject = stream;
        await node.play();
      } catch {
        stop();
        if (node.isConnected) setProblem('Camera unavailable. Choose photos instead.');
      }
    }
    void start();
    return stop;
  }, []);
  async function shoot() {
    setBusy(true);
    const node = video.current!;
    try {
      const photo = await still(node);
      if (!node.isConnected) return;
      setProblem('');
      take(new File([photo], `Photo-${Date.now()}.${photo.type === 'image/png' ? 'png' : 'jpg'}`, { type: photo.type }));
    } catch {
      setProblem('Could not take a photo. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return <>
    <div class="finder">
      <div class="frame" style={{ '--ratio': ratio || 1 }}>
        <video playsInline muted ref={video} onResize={e => setRatio(e.currentTarget.videoWidth / e.currentTarget.videoHeight)} />
        {previous && !!ratio && <div class={`overlap${up ? ' reverse' : ''}`}>
          <Preview file={previous} alt="Overlap with previous photo" />
          <button onClick={() => setUp(!up)} aria-label={up ? 'Move down the page' : 'Move up the page'}>
            <Icon name={up ? 'up' : 'down'} />Overlap
          </button>
        </div>}
      </div>
      {problem && <p role="alert">{problem}</p>}
    </div>
    <div class="shutter">
      <button disabled={busy} onClick={choose}>Choose photos</button>
      <button disabled={busy || !ratio} class="main" aria-label="Take photo" onClick={shoot}><Icon name="camera" /></button>
      {native && <button disabled={busy} onClick={native}>Phone camera<small>Full resolution</small></button>}
    </div>
  </>;
}

export function LongPage({ files, set, back, close, discard, error, upload, wide }: {
  files: File[]; set: (files: File[]) => void; back: () => void; close: () => void; discard: ComponentChildren;
  error?: string; upload: () => void; wide: boolean;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const native = useRef<HTMLInputElement>(null);
  const [framing, frame] = useState(!error && (files.length === 1 || (!wide && !files.length)));
  const [retake, replace] = useState(false);
  const [at, select] = useState(Math.max(0, files.length - 1));
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => selected.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), [at, framing]);
  const problem = files.length > 10 ? 'Choose up to 10 photos for one page.' :
    files.some(file => !/^image\/(png|jpeg)$/.test(file.type)) ? 'Choose JPEG or PNG photos only.' :
      uploadIsTooLarge(files) ? 'Remove photos to stay under 95 MB.' : undefined;
  function add(photos: File[], more = false) {
    if (!photos.length) return;
    const next = files.slice();
    if (retake) next[at] = photos[0]!;
    else {
      next.push(...photos);
      select(next.length - 1);
    }
    set(next);
    frame(more && !retake && next.length < 10 && !uploadIsTooLarge(next));
    replace(false);
  }
  function picked(input: HTMLInputElement) {
    add(Array.from(input.files ?? []));
    input.value = '';
  }
  function review() {
    frame(false);
    replace(false);
  }
  const count = files.length;
  const title = framing ? retake ? `Retake ${at + 1}` : `Photo ${count + 1}` : 'Long page';
  const tools = framing && count ? <button onClick={review}>Review ({count})</button> : null;
  return <Dialog title={title} tools={tools} close={framing ? count ? review : back : close} look="scan long-page">
    <input hidden type="file" accept="image/jpeg,image/png" multiple={!retake} ref={picker} onChange={e => picked(e.currentTarget)} />
    <input hidden type="file" accept="image/jpeg,image/png" capture="environment" ref={native} onChange={e => picked(e.currentTarget)} onCancel={review} />
    {framing ? <Camera previous={files[retake ? at - 1 : count - 1]} take={file => add([file], true)}
      choose={() => picker.current?.click()} native={wide ? undefined : () => {
        native.current?.click();
        frame(false);
      }} /> : <>
      {!!count && <div class="proofs">
        <div class="proof"><Preview file={files[at]!} alt={`Photo ${at + 1} of ${count}`} /></div>
        <div class="thumbnails">{files.map((file, i) =>
          <button key={i} ref={i === at ? selected : undefined} aria-label={`Photo ${i + 1}`} aria-pressed={i === at} onClick={() => select(i)}>
            <Preview file={file} />
          </button>)}</div>
      </div>}
      {(problem || error) && <p role="alert">{problem || error}</p>}
      {discard || <div class="review">
        {!!count && <div class="actions">
          <span>{at + 1} / {count}</span>
          <button onClick={() => { replace(true); frame(true); }}><Icon name="camera" />Retake</button>
          <button onClick={() => {
            set(files.filter((_, i) => i !== at));
            select(Math.max(0, Math.min(at, count - 2)));
          }}><Icon name="delete" />Remove</button>
        </div>}
        {count < 10 && <div class="actions">
          <button onClick={() => frame(true)}><Icon name="camera" />{count ? 'More of this page' : 'Take photo'}</button>
          <button onClick={() => picker.current?.click()}>Choose photos</button>
        </div>}
        <div class="actions">
          <button onClick={back}>{count > 1 ? 'Separate pages' : 'Back'}</button>
          <button class="main" onClick={upload} disabled={count < 2 || !!problem}>
            <Icon name="check" />{count < 2 ? '2–10 photos' : 'Add 1 page'}
          </button>
        </div>
      </div>}
    </>}
  </Dialog>;
}
