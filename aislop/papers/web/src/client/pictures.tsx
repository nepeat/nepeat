import { createContext, type JSX, type RefObject } from 'preact';
import { useContext, useLayoutEffect, useState } from 'preact/hooks';
import { api, checkPicture } from './api.js';

export const PauseThumbnails = createContext(false);

const pictures = new Map<string, { controller: AbortController; blob: Promise<Blob>; users: number }>();

function usePicture(src: string, first: boolean) {
  const [image, set] = useState<{ src: string; url?: string }>();
  useLayoutEffect(() => {
    set(undefined);
    if (src.startsWith('data:')) return;
    let picture = pictures.get(src);
    if (!picture) {
      const controller = new AbortController();
      picture = { controller, blob: api.picture(src, first, controller.signal), users: 0 };
      pictures.set(src, picture);
    }
    picture.users++;
    let active = true;
    let url: string | undefined;
    void picture.blob.then(blob => {
      if (!active) return;
      url = URL.createObjectURL(blob);
      set({ src, url });
    }, () => {
      if (pictures.get(src) === picture) pictures.delete(src);
      if (active) set({ src });
    });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
      if (--picture.users === 0) {
        if (pictures.get(src) === picture) pictures.delete(src);
        picture.controller.abort();
      }
    };
  }, [src]);
  if (src.startsWith('data:')) return { url: src, error: false };
  return { url: image?.src === src ? image.url : undefined, error: image?.src === src && !image.url };
}

type PictureProps = Pick<JSX.IntrinsicElements['img'], 'class' | 'onLoad' | 'draggable' | 'decoding'> & {
  src: string; alt: string; first?: boolean; onError?: () => void;
};

export function Picture({ src, first = false, onError, ...props }: PictureProps) {
  const { url, error } = usePicture(src, first);
  useLayoutEffect(() => {
    if (!error) return;
    void checkPicture(new URL(src, location.href).href);
    onError?.();
  }, [src, error]);
  return url ? <img {...props} srcset={url === src ? undefined : url} src={src} onError={onError} /> : null;
}

export function Rough({ src }: { src: string }) {
  const { url } = usePicture(src, false);
  return url ? <span class="pointer-events-none absolute inset-0" style={{ background: `0 0 / 100% 100% url("${url}")` }} /> : null;
}

const slots = new Map<Element, (show: boolean) => void>();
const waiting = new Set<Element>();
const loading = new Set<Element>();
let observer: IntersectionObserver | undefined;

function fill() {
  for (const slot of waiting) {
    if (loading.size >= 4) break;
    waiting.delete(slot);
    loading.add(slot);
    slots.get(slot)!(true);
  }
}

function watch(slot: Element, show: (visible: boolean) => void) {
  observer ??= new IntersectionObserver(entries => {
    for (const { target, intersectionRatio } of entries) {
      const change = slots.get(target);
      if (!change) continue;
      if (intersectionRatio > 0) {
        if (!loading.has(target)) waiting.add(target);
      } else {
        waiting.delete(target);
        if (loading.delete(target)) change(false);
      }
    }
    fill();
  }, { threshold: Number.EPSILON });
  slots.set(slot, show);
  observer.observe(slot);
  return () => {
    observer!.unobserve(slot);
    slots.delete(slot);
    waiting.delete(slot);
    if (loading.delete(slot)) queueMicrotask(fill);
  };
}

export function useThumbnail(slot: RefObject<Element | null>, key: string, first: boolean) {
  const paused = useContext(PauseThumbnails);
  const [started, start] = useState<string>();
  const [finished, finish] = useState<string>();
  const done = finished === key;
  useLayoutEffect(() => {
    if (!key || done || first || paused) return start(undefined);
    return watch(slot.current!, show => start(show ? key : undefined));
  }, [key, done, first, paused]);
  return {
    show: first || done || !paused && started === key,
    finish: () => finish(key),
  };
}
