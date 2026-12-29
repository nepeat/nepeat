import { useEffect, useRef, useState } from 'preact/hooks';
import type { RackView } from '../../shared/types.js';
import { grabFrame } from '../scanning/pictures.js';
import { readFrame } from '../scanning/reader.js';
import { trackRack } from './track.js';

export function useRackCamera(rack: RackView, close: () => void) {
  const video = useRef<HTMLVideoElement>(null);
  const [view, setView] = useState<ReturnType<ReturnType<typeof trackRack>>>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let stream: MediaStream | undefined;
    let stopped = false;
    let timer: number | undefined;
    const stop = () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
    const hidden = () => {
      if (document.hidden) {
        stop();
        close();
      }
    };
    const failed = () => {
      if (!stopped) setError('Camera unavailable. Check camera access or open the rack photo instead.');
      stop();
    };
    const start = async () => {
      const track = trackRack(rack, location.host);
      const canvas = document.createElement('canvas');
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false,
      });
      const source = video.current;
      if (!source || stopped) return stop();
      source.srcObject = stream;
      await source.play();
      const next = async () => {
        if (stopped) return;
        const picture = grabFrame(source, canvas);
        if (picture) {
          const { width, height } = picture;
          const hits = await readFrame(picture, false);
          if (stopped) return;
          setView(track(hits, width, height, performance.now()));
        }
        timer = window.setTimeout(() => void next().catch(failed), 135);
      };
      await next();
    };
    document.addEventListener('visibilitychange', hidden);
    void start().catch(failed);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      stop();
    };
  }, [rack]);
  return { video, view, error };
}
