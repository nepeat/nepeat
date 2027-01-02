import { useEffect, useState } from 'preact/hooks';
import { Panel } from '@aislop/frontend/parts';
import type { Picture } from '../protocol/types.js';
import { frame, large, PictureView, useObjectUrl } from './view.js';

const EXTENSIONS = { jpeg: 'jpg', bmp: 'bmp', tiff: 'tif', unknown: 'bin' } as const;

const bytes = (count: number) => count < 1024 ? `${count} B` : `${(count / 1024).toFixed(1)} kB`;
const time = (at: number) => new Date(at).toLocaleTimeString();
const stamp = (at: number) => new Date(at).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

function Large({ picture }: { picture: Picture }) {
  const [size, setSize] = useState<string>();
  const url = useObjectUrl(picture);
  return <figure class={large}>
    <div class={frame}><PictureView picture={picture} label={`Picture from ${time(picture.at)}`} sized={(width, height) => setSize(`${width} × ${height} px`)} /></div>
    <figcaption class="flex flex-wrap items-center justify-between gap-2">
      <span>{[size, bytes(picture.data.length), picture.format.toUpperCase()].filter(Boolean).join(' · ')}</span>
      <a class="button" href={url} download={`stripes-${stamp(picture.at)}.${EXTENSIONS[picture.format]}`}>Download</a>
    </figcaption>
  </figure>;
}

/** `live` takes the place of the large picture for as long as it is there. */
export function Gallery({ pictures, live }: { pictures: readonly Picture[]; live?: Picture }) {
  const [chosen, choose] = useState<Picture>();
  useEffect(() => choose(undefined), [pictures[0]]);
  const shown = chosen && pictures.includes(chosen) ? chosen : pictures[0];
  return <Panel>
    <h2>Pictures</h2>
    {live && <div class={`${frame} *:w-full *:object-contain`}><PictureView picture={live} label="View finder" /></div>}
    {!shown ? !live && <small>None yet</small> : <>
      {!live && <Large key={`${shown.at}-${shown.data.length}`} picture={shown} />}
      {pictures.length > 1 && <ul class="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2">
        {pictures.map(picture => <li key={picture}>
          <button class="h-[4.5rem] w-full overflow-hidden p-1 *:max-h-full *:min-h-0 *:max-w-full *:object-contain" aria-pressed={picture === shown} onClick={() => { choose(picture === pictures[0] ? undefined : picture); }}>
            <PictureView picture={picture} label={time(picture.at)} />
          </button>
        </li>)}
      </ul>}
    </>}
  </Panel>;
}
