import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Card, Choice, Place, Value } from '../shared/types.js';
import { transport } from './api.js';
import { FIGURES } from './icons.js';
import { useRedaction } from './cover.js';
import { CoveredPage, type Layout } from './covered-page.js';

const colors = ['#1d5c63', '#a4461c', '#3b3f8f', '#2c6a3f', '#8a2b3f', '#5b4a8a', '#7a5200', '#1f5f94',
  '#5d6b1f', '#46545a', '#7b3a74', '#0f6b5c', '#8c4a2f', '#2f4f7a', '#6a5a14', '#93324f'];
const drawings: [keyof typeof FIGURES, RegExp][] = [
  ['roll', /\broll|\btape|filament/i], ['washer', /wash(ing|er)|laundry|dryer/i], ['boiler', /boiler|furnace|heat(er|ing)/i],
  ['espresso', /espresso|coffee/i], ['printer', /print/i], ['relay', /relay|\bboard/i], ['chip', /converter|regulator|sensor|module|driver/i],
];

function Drawn({ doc }: { doc: Card }) {
  const { hide } = useRedaction();
  const maker = doc.maker || doc.sender || doc.kind;
  let hash = 2166136261;
  for (const letter of maker.trim().toLowerCase()) hash = Math.imul(hash ^ letter.codePointAt(0)!, 16777619) >>> 0;
  const color = colors[hash % colors.length];
  const figure = [doc.title, [doc.thing?.name, doc.thing?.model, doc.model].join(' ')]
    .map(text => drawings.find(([, words]) => words.test(text))?.[0]).find(Boolean) ?? 'book';
  return <span class="drawn" style={{ '--color': color }}>
    <b>{hide(maker)}</b>
    <svg viewBox="0 0 850 1100" aria-hidden="true">
      <g transform="translate(235 230) scale(1.28)" fill="none" stroke="white" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">{FIGURES[figure]}</g>
    </svg>
    <strong>{hide(doc.title)}</strong><small>{hide(doc.model || doc.thing?.model)}</small>
  </span>;
}

function box({ box: [x, y, width, height] }: Place) {
  return { left: `${100 * x}%`, top: `${100 * y}%`, width: `${100 * width}%`, height: `${100 * height}%` };
}

interface Full { ratio: number; rough: boolean; done: (ratio?: number) => void; lines: (lines: Layout['lines']) => void }

/** A picture that is still coming when its page goes should not hold up the next ones. */
function cancel(img: HTMLImageElement | null) {
  return img ? () => img.removeAttribute('src') : undefined;
}

/**
 * `unread`: the server has not come to this page. It asks for it again once that changes. `full`: large, in a box of this
 * ratio. `rough`: the small picture stands in for it. `done` gets the ratio of the picture, or nothing when there
 * is none to see. `lines` gets those that came with a covered one.
 */
export function Sheet({ doc, page = 1, places, cover, full, unread = false, original = false }: {
  doc: Pick<Card, 'id'>; page?: number; places?: Place[]; cover?: Card; full?: Full;
  unread?: boolean; original?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const { match } = useRedaction();
  const sheet = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => setFailed(false), [unread]);
  useLayoutEffect(() => {
    if (!failed) return;
    const retry = () => setFailed(false);
    let away = false;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) away = true;
        else if (away) retry();
      }
    });
    observer.observe(sheet.current!);
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    return () => {
      observer.disconnect();
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
    };
  }, [failed]);
  const [own, setOwn] = useState(850 / 1100);
  const ratio = full?.ratio ?? own;
  const setRatio = full?.done ?? setOwn;
  const isWaiting = !!full && !!match && unread;
  useLayoutEffect(() => { if (isWaiting) full!.done(); }, [isWaiting]);
  const art = cover?.plain && ['Manual', 'Datasheet'].includes(cover.kind);
  const alt = full ? `${original ? 'Original photo' : 'Page'} ${page}` : '';
  const src = art || match ? '' : transport.image(doc.id, page, full ? 'full' : 'thumb', original);
  return <span ref={sheet} class={`sheet${full ? ' full' : ''}`} style={{ '--ratio': full ? undefined : ratio }}>
    {cover?.pages === 0 ? <span class="missing">Unreadable</span> : art ? <Drawn doc={cover!} /> :
      failed || isWaiting ? <span class="missing">{unread ? 'Not read yet' : 'Page unavailable'}</span> :
        <span class="print" style={{ background: full?.rough && src && !original && !unread ? `0 0 / 100% 100% url("${transport.image(doc.id, page, 'thumb')}")` : undefined,
          aspectRatio: full ? undefined : ratio, width: full ? undefined : `${Math.min(1, ratio * 1100 / 850) * 100}%` }}>
          {match ? !unread &&
            <CoveredPage id={doc.id} page={page} full={!!full} original={original} match={match} alt={alt} ratio={setRatio} hidden={full?.done} lines={original ? undefined : full?.lines} /> :
            <img ref={full && cancel} src={src} alt={alt} decoding={full ? 'async' : undefined} loading={full || src.startsWith('data:') ? 'eager' : 'lazy'}
            onLoad={({ currentTarget: img }) => setRatio(img.naturalWidth / img.naturalHeight)} onError={() => {
              setFailed(true);
              full?.done();
            }} />}
          {!original && places?.map((place, i) => <i key={i} class="spot" style={box(place)} />)}
        </span>}
    {cover && cover.ready < cover.pages && <i class="reading" />}
  </span>;
}

export function Focus({ doc, value, all, choose }: {
  doc: Card; value: Value; all?: boolean; choose?: (choice: Choice) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { match, hide } = useRedaction();
  const [size, setSize] = useState<[number, number]>([0, 0]);
  const [ratio, setRatio] = useState(850 / 1100);
  useLayoutEffect(() => {
    const node = ref.current!;
    const observer = new ResizeObserver(() => setSize([node.clientWidth, node.clientHeight]));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const page = value.place?.page ?? value.choices.find(c => c.place)?.place?.page ?? 1;
  const picks = [value, ...value.choices].filter(c => c.place?.page === page);
  const [w, h] = size;
  let width = all ? Math.min(w, h * ratio) : w;
  let left = (w - width) / 2;
  let top = 0;
  if (!all && picks.length) {
    const boxes = picks.map(c => c.place!.box);
    const x = Math.min(...boxes.map(b => b[0]));
    const y = Math.min(...boxes.map(b => b[1]));
    const right = Math.max(...boxes.map(b => b[0] + b[2]));
    const bottom = Math.max(...boxes.map(b => b[1] + b[3]));
    width = Math.max(w, Math.min(w * 1.7, w / (right - x + .07), h * ratio / (bottom - y + .055)));
    left = Math.min(0, Math.max(w - width, (w - (x + right) * width) / 2));
    top = Math.min(0, Math.max(h - width / ratio, (h - (y + bottom) * width / ratio) / 2));
  }
  return <div ref={ref} class={`pageview${all ? ' loose' : ''}`}>
    <div class="page" style={{ left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${width / ratio}px` }}>
      {match ? <CoveredPage id={doc.id} page={page} full match={match} alt={`Page ${page}`} ratio={setRatio} /> :
        <img src={transport.image(doc.id, page, 'full')} alt={`Page ${page}`} onLoad={({ currentTarget: img }) => setRatio(img.naturalWidth / img.naturalHeight)} />}
      {picks.map((pick, i) => choose && pick.value ?
        <button key={i} class="spot spot-pick" aria-pressed={pick === value} aria-label={hide(pick.value, true)}
          style={box(pick.place!)} onClick={() => choose({ value: pick.value!, place: pick.place })} /> :
        <i key={i} class="spot" style={box(pick.place!)} />)}
    </div>
  </div>;
}
