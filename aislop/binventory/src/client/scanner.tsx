import { useEffect, useRef, useState } from 'preact/hooks';
import { Icon } from './icons.js';
import { CodeEntry } from './ui.js';

const LONGEST_SIDE = 1280;
const PAUSE_BETWEEN_FRAMES = 120;
const OUT_OF_VIEW_AFTER = 2000;

const loadDecoder = () => import('./decoder.js');

function describeCameraError(error: unknown): string {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError') return 'The browser is not allowed to use the camera.';
  if (name === 'NotFoundError') return 'This device has no camera.';
  return 'The camera could not be started.';
}

function grabFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement): ImageData | null {
  const { videoWidth, videoHeight } = video;
  if (!videoWidth || video.paused) return null;
  const scale = Math.min(1, LONGEST_SIDE / Math.max(videoWidth, videoHeight));
  canvas.width = Math.round(videoWidth * scale);
  canvas.height = Math.round(videoHeight * scale);
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

function Camera({ onCode }: { onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const report = useRef(onCode);
  report.current = onCode;
  const [problem, setProblem] = useState<string>();
  const [track, setTrack] = useState<MediaStreamTrack>();
  const [lit, setLit] = useState(false);
  const [hit, setHit] = useState(0);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | undefined;
    let inView = { code: '', at: 0 };
    const canvas = document.createElement('canvas');

    const watch = async () => {
      const { decode } = await loadDecoder();
      while (!stopped) {
        const frame = video.current && grabFrame(video.current, canvas);
        const code = frame && (await decode(frame));
        if (code && !stopped) {
          const now = Date.now();
          const isNew = code !== inView.code || now - inView.at > OUT_OF_VIEW_AFTER;
          inView = { code, at: now };
          if (isNew) {
            navigator.vibrate?.(60);
            setHit((count) => count + 1);
            report.current(code);
          }
        }
        await new Promise((resolve) => setTimeout(resolve, PAUSE_BETWEEN_FRAMES));
      }
    };

    const start = async () => {
      if (!navigator.mediaDevices) throw new Error('no camera access');
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
      if (stopped || !video.current) return stream.getTracks().forEach((each) => each.stop());
      video.current.srcObject = stream;
      setTrack(stream.getVideoTracks()[0]);
      await video.current.play();
      await watch();
    };
    start().catch((error: unknown) => {
      if (stopped) return;
      console.error(error);
      setProblem(describeCameraError(error));
    });

    const resume = () => {
      if (document.visibilityState !== 'visible' || !stream) return;
      if (stream.getVideoTracks()[0]?.readyState === 'ended') setAttempt((count) => count + 1);
      else void video.current?.play().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', resume);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', resume);
      stream?.getTracks().forEach((each) => each.stop());
    };
  }, [attempt]);

  const readPhoto = async (file: File | undefined) => {
    if (!file) return;
    const { decode } = await loadDecoder();
    const code = await decode(file).catch(() => null);
    if (code) report.current(code);
    else setProblem('No code was found in that photo.');
  };

  const hasLight = Boolean((track?.getCapabilities?.() as { torch?: boolean } | undefined)?.torch);
  const toggleLight = async () => {
    await track?.applyConstraints({ advanced: [{ torch: !lit } as MediaTrackConstraintSet] });
    setLit(!lit);
  };

  return (
    <div class="camera">
      <video ref={video} playsInline muted autoPlay hidden={Boolean(problem)} />
      {!problem && <div key={hit} class={`sight ${hit > 0 ? 'sight-hit' : ''}`} />}
      {hasLight && (
        <button type="button" class="light" aria-pressed={lit} onClick={toggleLight}>
          <Icon name="light" label={lit ? 'Turn the light off' : 'Turn the light on'} />
        </button>
      )}
      {problem && (
        <div class="camera-problem" role="alert">
          <p>{problem} You can type the code, or take a photo of it.</p>
          <label class="button">
            Take a photo
            <input
              type="file"
              accept="image/*"
              capture="environment"
              onChange={(event) => readPhoto(event.currentTarget.files?.[0])}
            />
          </label>
        </div>
      )}
    </div>
  );
}

interface ScanPanelProps {
  label: string;
  onCode: (code: string) => void;
}

export const ScanPanel = ({ label, onCode }: ScanPanelProps) => (
  <div class="scan-panel">
    <Camera onCode={onCode} />
    <CodeEntry label={label} onCode={onCode} />
  </div>
);
