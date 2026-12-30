import { useEffect, useState } from 'preact/hooks';
import { Icon } from './icons.js';

/** Dozens of photos in full size are more than a phone has memory for. */
const WIDE = 180;
const small = new WeakMap<File, Promise<string | undefined>>();

async function shrink(file: File) {
  const canvas = document.createElement('canvas');
  try {
    const picture = await createImageBitmap(file, { resizeWidth: WIDE, resizeQuality: 'medium' });
    canvas.width = picture.width;
    canvas.height = picture.height;
    canvas.getContext('2d')!.drawImage(picture, 0, 0);
    picture.close();
    return canvas.toDataURL('image/jpeg', .8);
  } catch {
    return undefined;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export function Thumb({ file }: { file: File }) {
  const [src, set] = useState<string>();
  useEffect(() => {
    set(undefined);
    if (!file.type.startsWith('image/')) return;
    let shown = true;
    let picture = small.get(file);
    if (!picture) small.set(file, picture = shrink(file));
    void picture.then(url => { if (shown) set(url); });
    return () => { shown = false; };
  }, [file]);
  return src ? <img src={src} alt="" /> : <Icon name="paper" />;
}

export function Preview({ file, alt }: { file: File; alt: string }) {
  const [src, set] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(file);
    set(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return src ? <img src={src} alt={alt} /> : null;
}
