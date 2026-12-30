import { useEffect, useRef, useState } from 'preact/hooks';
import { decode } from '../decoder.js';
import { useAction } from '../hooks.js';
import { Icon } from '../icons.js';
import { PhotoButton } from '../photo-button.js';
import { MissingPart, needsReload } from '../parts.js';
import { ReloadButton } from '../ui.js';
import { createChooser } from './aim.js';
import { grabFrame } from './pictures.js';
import { prepareReader, readFrame } from './reader.js';
import type { Report, Sighting } from './types.js';

export const cameraBox = 'camera relative overflow-hidden rounded-t-md bg-on-label text-white';
export const cameraVideo = 'aspect-[4/3] w-full object-cover';
const round = 'absolute min-w-12 p-0';
const shade = 'bg-on-label/70 text-white';

const FRAME_INTERVAL = 50;
const THOROUGH_EVERY = 4;
const KEEP_OUTLINE_FOR = 300;

function describeCameraError(error: unknown): string {
  if (error instanceof MissingPart) return error.message;
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError') return 'The browser is not allowed to use the camera.';
  if (name === 'NotFoundError') return 'This device has no camera.';
  return 'The camera could not be started.';
}

const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time));
const nextFrame = (video: HTMLVideoElement) => new Promise((resolve) => video.requestVideoFrameCallback(resolve));

interface View {
  width: number;
  height: number;
  sightings: Sighting[];
  picked: Sighting;
}

/** Draws every code that was read, with the picked one filled in. It lines up with the video because both are cut off the same way. */
const Outlines = ({ width, height, sightings, picked }: View) => (
  <svg class="outlines" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    {sightings.map((sighting, at) => (
      <polygon
        key={at}
        class={sighting === picked ? 'picked' : ''}
        points={sighting.outline.map((point) => point.join()).join(' ')}
      />
    ))}
  </svg>
);

interface CameraProps {
  report: Report;
  onClose: () => void;
}

export function Camera({ report, onClose }: CameraProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string>();
  const [track, setTrack] = useState<MediaStreamTrack>();
  const [isLit, setLit] = useState(false);
  const light = useAction();
  const [view, setView] = useState<View>();
  const [hits, setHits] = useState(0);
  const [trying, setTrying] = useState(false);

  useEffect(() => {
    let isStopped = false;
    let hideHint: number | undefined;
    const holdStill = () => {
      if (isStopped) return;
      setTrying(true);
      window.clearTimeout(hideHint);
      hideHint = window.setTimeout(() => setTrying(false), 750);
    };
    let stream: MediaStream | undefined;
    const stop = () => {
      isStopped = true;
      window.clearTimeout(hideHint);
      stream?.getTracks().forEach((each) => each.stop());
    };

    const watch = async (source: HTMLVideoElement) => {
      const canvas = document.createElement('canvas');
      const camera = crypto.randomUUID();
      const choose = createChooser();
      let seenAt = 0;
      for (let frame = 1; !isStopped; frame++) {
        const startedAt = performance.now();
        const picture = grabFrame(source, canvas);
        if (picture) {
          const { width, height } = picture;
          const sightings = await readFrame(picture, frame % THOROUGH_EVERY === 0, holdStill, camera);
          if (isStopped) return;
          const now = performance.now();
          const { picked, isNew } = choose(sightings, width, height, now);
          if (picked) {
            setTrying(false);
            seenAt = now;
            setView({ width, height, sightings, picked });
          } else if (now - seenAt > KEEP_OUTLINE_FOR) {
            setView(undefined);
          }
          if (picked && isNew) {
            navigator.vibrate?.(60);
            setHits((count) => count + 1);
            report([picked.code], sightings);
          }
        }
        await pause(startedAt + FRAME_INTERVAL - performance.now());
        await nextFrame(source);
      }
    };

    const start = async () => {
      if (!navigator.mediaDevices) throw new Error('no camera access');
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
      const source = video.current;
      if (isStopped || !source) return stop();
      source.srcObject = stream;
      setTrack(stream.getVideoTracks()[0]);
      await source.play();
      await watch(source);
    };
    prepareReader();
    start().catch((error: unknown) => {
      if (isStopped || !video.current) return;
      console.error(error);
      stop();
      setProblem(describeCameraError(error));
    });
    return stop;
  }, []);

  const readPhoto = async (file: File | undefined) => {
    if (!file) return;
    try {
      const code = await decode(file, (hit) => report([hit.code], [hit]));
      if (!code) setProblem('No code was found in that photo.');
    } catch (error) {
      setProblem(error instanceof MissingPart ? error.message : 'No code was found in that photo.');
    }
  };

  const hasLight = Boolean((track?.getCapabilities?.() as { torch?: boolean } | undefined)?.torch);
  const toggleLight = () => void light.run(async () => {
    await track?.applyConstraints({ advanced: [{ torch: !isLit } as MediaTrackConstraintSet] });
    setLit(!isLit);
  });

  return (
    <div class={cameraBox}>
      <video ref={video} class={`${cameraVideo} ${problem ? 'hidden' : 'block'}`} playsInline muted autoPlay hidden={Boolean(problem)} />
      {!problem && <div key={hits} class={`pointer-events-none absolute inset-x-[18%] inset-y-[16%] rounded-md border-3 border-white/75 ${hits > 0 ? 'animate-[hit_0.6s_ease-out] motion-reduce:animate-none motion-reduce:border-label' : ''}`} />}
      {!problem && view && <Outlines {...view} />}
      {!problem && trying && !view && !light.error && <span class="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-on-label/88 px-3 py-1 font-semibold whitespace-nowrap text-white before:mr-2 before:inline-block before:size-2 before:rounded-full before:bg-label before:content-['']" role="status">Hold still</span>}
      {!problem && hasLight && (
        <button type="button" class={`${round} right-2 bottom-2 ${isLit ? 'bg-label! text-on-label!' : shade}`} aria-pressed={isLit} disabled={light.busy} onClick={toggleLight}>
          <Icon name="light" label={isLit ? 'Turn the light off' : 'Turn the light on'} />
        </button>
      )}
      {!problem && light.error && <span class="absolute right-[4rem] bottom-3 left-2 rounded-md bg-on-label/90 p-2 text-center" role="alert">Could not turn the light {isLit ? 'off' : 'on'}.</span>}
      <button type="button" class={`camera-close ${round} top-2 right-2 ${shade}`} onClick={onClose}>
        <Icon name="close" label="Close the camera" />
      </button>
      {problem && needsReload(problem) && (
        <div class="camera-problem p-5 [&_.button]:bg-white [&_.button]:text-on-label" role="alert">
          <p class="mt-0 mr-12">{problem}</p>
          <ReloadButton />
        </div>
      )}
      {problem && !needsReload(problem) && (
        <div class="camera-problem p-5 [&_.button]:bg-white [&_.button]:text-on-label" role="alert">
          <p class="mt-0 mr-12">{problem} You can type the code, or take a photo of it.</p>
          <PhotoButton onFiles={([file]) => readPhoto(file)}>Add a photo</PhotoButton>
        </div>
      )}
    </div>
  );
}
