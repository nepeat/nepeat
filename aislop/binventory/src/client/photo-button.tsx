import { createPortal } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Dialog } from './dialog.js';
import { Icon } from './icons.js';

/** Around the button and the questions about what was read. */
export const photoPanel = 'label-photos mt-4 rounded-md bg-surface p-4 [&_p]:mx-0 [&_p]:mt-2 [&_p]:mb-0';

interface Props {
  children: string;
  class?: string;
  icon?: boolean;
  inputLabel?: string;
  disabled?: boolean;
  multiple?: boolean;
  pdf?: boolean;
  onFiles: (files: [File, ...File[]]) => void;
}

const source = 'min-h-[6.5rem] flex-col px-1';

function Webcam({ onPhoto, upload }: { onPhoto: (photo: File) => void; upload: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let closed = false;
    let stream: MediaStream | undefined;
    const stop = () => stream?.getTracks().forEach((track) => track.stop());
    void navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } } }).then((camera) => {
      stream = camera;
      if (closed) stop();
      else video.current!.srcObject = camera;
    }).catch(() => setFailed(true));
    return () => {
      closed = true;
      stop();
    };
  }, []);
  const take = () => {
    const frame = video.current!;
    const canvas = document.createElement('canvas');
    canvas.width = frame.videoWidth;
    canvas.height = frame.videoHeight;
    canvas.getContext('2d')!.drawImage(frame, 0, 0);
    setReady(false);
    canvas.toBlob((blob) => {
      if (!video.current) return;
      if (blob) onPhoto(new File([blob], 'photo.jpg', { type: blob.type }));
      else setFailed(true);
    }, 'image/jpeg', 0.95);
  };
  return failed ? (
    <>
      <p role="alert">The camera could not be started.</p>
      <button type="button" onClick={upload}>Upload photo</button>
    </>
  ) : (
    <>
      <video class="my-3 block max-h-[50dvh] w-full rounded-md" ref={video} muted playsInline autoPlay onPlaying={() => setReady(true)} />
      <button type="button" class="primary wide" disabled={!ready} onClick={take}>Take a photo</button>
    </>
  );
}

export function PhotoButton({ children, class: look = '', icon, inputLabel, disabled, multiple, pdf, onFiles }: Props) {
  const upload = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState<'choose' | 'webcam'>();
  const native = matchMedia('(pointer: coarse)').matches;
  const [webcam, setWebcam] = useState(false);
  useEffect(() => {
    const devices = navigator.mediaDevices;
    if (native || !devices?.enumerateDevices) return;
    const check = () => void devices.enumerateDevices()
      .then((list) => setWebcam(list.some((device) => device.kind === 'videoinput')))
      .catch(() => setWebcam(false));
    check();
    devices.addEventListener('devicechange', check);
    return () => devices.removeEventListener('devicechange', check);
  }, [native]);
  return (
    <>
      <button type="button" class={`button ${look}`} disabled={disabled} aria-haspopup={native || webcam ? 'dialog' : undefined}
        onClick={() => native || webcam ? setOpen('choose') : upload.current?.click()}>
        {icon && <Icon name="camera" />}{children}
      </button>
      <input ref={upload} hidden type="file" aria-label={inputLabel ?? children} accept={pdf ? 'image/*,application/pdf' : 'image/*'}
        multiple={multiple} disabled={disabled} onChange={({ currentTarget }) => {
          const [first, ...others] = currentTarget.files ?? [];
          currentTarget.value = '';
          if (first) onFiles([first, ...others]);
        }} />
      {open && createPortal(
        <Dialog title={open === 'webcam' ? 'Camera' : pdf ? 'Add a photo or PDF' : 'Add a photo'} class="photo-picker" focusNothing
          onClose={() => setOpen(undefined)}
          action={<form method="dialog"><button class="link min-w-touch -outline-offset-3" aria-label="Close"><Icon name="close" /></button></form>}>
          {(_, finish) => {
            const choose = () => {
              finish();
              upload.current?.click();
            };
            const taken = (photo: File) => {
              finish();
              onFiles([photo]);
            };
            return open === 'webcam' ? <Webcam onPhoto={taken} upload={choose} /> : (
              <div class="mt-3 grid grid-cols-2 gap-3 [&_.icon]:size-8">
                <button type="button" class={source} onClick={() => native ? camera.current?.click() : setOpen('webcam')}>
                  <Icon name="camera" />Camera
                </button>
                <button type="button" class={source} onClick={choose}><Icon name="upload" />Upload photo</button>
                <input ref={camera} hidden type="file" accept="image/*" capture="environment" onCancel={finish}
                  onChange={({ currentTarget }) => {
                    const file = currentTarget.files?.[0];
                    if (file) taken(file);
                    else finish();
                  }} />
              </div>
            );
          }}
        </Dialog>, document.body,
      )}
    </>
  );
}
