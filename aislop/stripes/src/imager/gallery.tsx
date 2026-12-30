import { useState } from 'preact/hooks';
import type { Picture } from '../protocol/types.js';
import { PictureView, useObjectUrl } from './view.js';

const EXTENSIONS = { jpeg: 'jpg', bmp: 'bmp', tiff: 'tif', unknown: 'bin' } as const;

const bytes = (count: number) => count < 1024 ? `${count} B` : `${(count / 1024).toFixed(1)} kB`;
const time = (at: number) => new Date(at).toLocaleTimeString();
const stamp = (at: number) => new Date(at).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

function Large({ picture }: { picture: Picture }) {
  const [size, setSize] = useState<string>();
  const url = useObjectUrl(picture);
  return <figure class="imager-large">
    <div class="imager-frame"><PictureView picture={picture} label={`Picture from ${time(picture.at)}`} sized={(width, height) => setSize(`${width} × ${height} px`)} /></div>
    <figcaption>
      <span>{[size, bytes(picture.data.length), picture.format.toUpperCase()].filter(Boolean).join(' · ')}</span>
      <a class="button" href={url} download={`stripes-${stamp(picture.at)}.${EXTENSIONS[picture.format]}`}>Download</a>
    </figcaption>
  </figure>;
}

export function Gallery({ pictures }: { pictures: readonly Picture[] }) {
  const [chosen, choose] = useState<Picture>();
  const shown = chosen && pictures.includes(chosen) ? chosen : pictures[0];
  return <section class="panel">
    <h2>Pictures</h2>
    {!shown ? <small>None yet</small> : <>
      <Large key={`${shown.at}-${shown.data.length}`} picture={shown} />
      {pictures.length > 1 && <ul class="imager-thumbs">
        {pictures.map(picture => <li key={picture}>
          <button aria-pressed={picture === shown} onClick={() => { choose(picture === pictures[0] ? undefined : picture); }}>
            <PictureView picture={picture} label={time(picture.at)} />
          </button>
        </li>)}
      </ul>}
    </>}
  </section>;
}
