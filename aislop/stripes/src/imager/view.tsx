import { useEffect, useRef, useState } from 'preact/hooks';
import type { Picture } from '../protocol/types.js';
import { readTiff } from './tiff.js';

export function useObjectUrl(picture: Picture | undefined): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!picture) return setUrl(undefined);
    const made = URL.createObjectURL(new Blob([picture.data as Uint8Array<ArrayBuffer>], { type: `image/${picture.format}` }));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [picture]);
  return url;
}

export const large = 'm-0 grid grid-cols-1 gap-3';
export const frame = 'grid min-h-[12rem] place-items-center overflow-hidden rounded-md bg-fill *:max-h-[70vh] *:max-w-full';

type Sized = (width: number, height: number) => void;

function Tiff({ picture, label, sized }: { picture: Picture; label: string; sized?: Sized }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    try {
      const { width, height, pixels } = readTiff(picture.data);
      const image = new ImageData(width, height);
      pixels.forEach((grey, index) => image.data.set([grey, grey, grey, 255], index * 4));
      Object.assign(canvas.current!, { width, height });
      canvas.current!.getContext('2d')!.putImageData(image, 0, 0);
      sized?.(width, height);
      setBroken(false);
    } catch {
      setBroken(true);
    }
  }, [picture]);
  return <>
    <canvas ref={canvas} role="img" aria-label={label} hidden={broken} />
    {broken && <span>TIFF</span>}
  </>;
}

export function PictureView({ picture, label, sized }: { picture: Picture; label: string; sized?: Sized }) {
  const url = useObjectUrl(picture.format === 'tiff' ? undefined : picture);
  if (picture.format === 'tiff') return <Tiff picture={picture} label={label} sized={sized} />;
  if (picture.format === 'unknown') return <span>?</span>;
  return <img src={url} alt={label} onLoad={event => sized?.(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)} />;
}
