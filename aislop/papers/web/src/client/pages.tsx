import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Card, Choice, Place, Value } from '../shared/types.js';
import { transport } from './api.js';
import { FIGURES } from './icons.js';
import { useRedaction } from './cover.js';
import { CoveredPage, missing, Unavailable, type Layout } from './covered-page.js';
import { Picture, Rough, useThumbnail } from './pictures.js';

const colors = ['#1d5c63', '#a4461c', '#3b3f8f', '#2c6a3f', '#8a2b3f', '#5b4a8a', '#7a5200', '#1f5f94',
  '#5d6b1f', '#46545a', '#7b3a74', '#0f6b5c', '#8c4a2f', '#2f4f7a', '#6a5a14', '#93324f'];
const drawings: [keyof typeof FIGURES, RegExp][] = [
  ['roll', /\broll|\btape|filament/i], ['washer', /wash(ing|er)|laundry|dryer/i], ['boiler', /boiler|furnace|heat(er|ing)/i],
  ['espresso', /espresso|coffee/i], ['printer', /print/i], ['relay', /relay|\bboard/i], ['chip', /converter|regulator|sensor|module|driver/i],
];

const line = 'absolute inset-x-[8%] font-bold! leading-[1.05]!';

function Drawn({ doc }: { doc: Card }) {
  const { hide } = useRedaction();
  const maker = doc.maker || doc.sender || doc.kind;
  let hash = 2166136261;
  for (const letter of maker.trim().toLowerCase()) hash = Math.imul(hash ^ letter.codePointAt(0)!, 16777619) >>> 0;
  const color = colors[hash % colors.length];
  const figure = [doc.title, [doc.thing?.name, doc.thing?.model, doc.model].join(' ')]
    .map(text => drawings.find(([, words]) => words.test(text))?.[0]).find(Boolean) ?? 'book';
  return <span class="drawn absolute inset-0 bg-[linear-gradient(var(--color)_69.09%,white_69.09%)] text-left font-condensed text-[8.7cqw] leading-[1.05] font-bold text-[#1d2426]" style={{ '--color': color }}>
    <b class={`${line} top-[7%] line-clamp-1! text-[6.35cqw]! text-white`}>{hide(maker)}</b>
    <svg class="block size-full" viewBox="0 0 850 1100" aria-hidden="true">
      <g transform="translate(235 230) scale(1.28)" fill="none" stroke="white" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">{FIGURES[figure]}</g>
    </svg>
    <strong class={`${line} top-[72%] line-clamp-2`}>{hide(doc.title)}</strong><small class={`${line} top-[91%] line-clamp-1! text-[5.4cqw]! text-(--color)`}>{hide(doc.model || doc.thing?.model)}</small>
  </span>;
}

/** A page in the column of the viewer. It keeps the height that the column gives it. */
export const leaf = 'sheet aspect-auto h-full shadow-none select-none transition-none [container-type:normal]';
const spot = 'spot absolute min-h-0 p-0';
const pickable = 'spot-pick rounded-[3px] bg-label/28 outline-2 outline-offset-1 outline-on-label aria-pressed:bg-label/28 aria-pressed:outline-[#8a5200] aria-pressed:outline-dashed';
const marked = 'bg-label/50 mix-blend-multiply';

function box({ box: [x, y, width, height] }: Place) {
  return { left: `${100 * x}%`, top: `${100 * y}%`, width: `${100 * width}%`, height: `${100 * height}%` };
}

interface Full { ratio: number; rough: boolean; done: (ratio?: number) => void; lines: (layout: Layout) => void }

/**
 * `unread`: the server has not come to this page. It asks for it again once that changes. `full`: large, in a box of this
 * ratio. `rough`: the small picture stands in for it. `done` gets the ratio of the picture, or nothing when there
 * is none to see. `shape` is the ratio before there is a picture. `lines` gets those that came with a covered one.
 */
export function Sheet({ doc, page = 1, places, cover, full, shape = 850 / 1100, unread = false, original = false, first = false }: {
  doc: Pick<Card, 'id' | 'digital'>; page?: number; places?: Place[]; cover?: Card; full?: Full; shape?: number;
  unread?: boolean; original?: boolean; first?: boolean;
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
  const [own, setOwn] = useState<number>();
  const ratio = full?.ratio ?? own ?? shape;
  const art = cover?.plain && ['Manual', 'Datasheet'].includes(cover.kind);
  const alt = full ? `${original ? 'Original photo' : 'Page'} ${page}` : '';
  const id = doc.digital && (places || cover?.pages === 0) ? doc.digital : doc.id;
  const src = art || match ? '' : transport.image(id, page, full ? 'full' : 'thumb', original);
  const unreadable = cover?.pages === 0 && !cover.digital;
  const thumb = useThumbnail(sheet, art || unreadable || failed ? '' : `${id}:${page}:${!!match}`, first || !!full || src.startsWith('data:'));
  function setRatio(value: number) {
    if (full) return full.done(value);
    setOwn(value);
    thumb.finish();
  }
  return <span ref={sheet} class={full ? leaf : 'sheet'} style={{ '--ratio': full ? undefined : ratio }}>
    {unreadable ? <span class={missing}>Unreadable</span> : art ? <Drawn doc={cover!} /> :
      failed && full ? <Unavailable unread={unread && !original} retry={() => setFailed(false)} /> :
      failed ? <span class={missing}>{id === doc.id && unread ? 'Not read yet' : 'Page unavailable'}</span> :
        <span class={`print relative block max-h-full w-full min-w-0 ${full ? 'h-full transition-none' : ''}`} style={{
          aspectRatio: full ? undefined : ratio, width: full ? undefined : `${Math.min(1, ratio * 1100 / 850) * 100}%` }}>
          {!thumb.show ? null : match ?
            <CoveredPage id={id} page={page} full={!!full} original={original} match={match} alt={alt} ratio={setRatio} unread={id === doc.id && (unread || !!cover && cover.ready < page)} failed={full?.done ?? thumb.finish} lines={original ? undefined : full?.lines} /> :
            <Picture class={`block size-full ${full ? 'pointer-events-none' : ''}`} first={first} src={src} alt={alt} decoding="async"
            onLoad={({ currentTarget: img }) => setRatio(img.naturalWidth / img.naturalHeight)} onError={() => {
              setFailed(true);
              full?.done();
            }} />}
          {full?.rough && src && !original && !unread && <Rough src={transport.image(id, page, 'thumb')} />}
          {!original && places?.map((place, i) => <i key={i} class={`${spot} ${marked} rounded-[2px]`} style={box(place)} />)}
        </span>}
    {cover && cover.ready < cover.pages && <i class="reading absolute inset-0 animate-[reading_1.1s_linear_infinite] bg-[linear-gradient(transparent_0_40%,rgb(255_210_31/0.5)_49%,var(--label)_50%,transparent_50.5%)] bg-size-[100%_200%]" />}
  </span>;
}

export function Focus({ doc, value, all, choose }: {
  doc: Card; value: Value; all?: boolean; choose?: (choice: Choice) => void;
}) {
  const id = !doc.pages && doc.digital ? doc.digital : doc.id;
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
  return <div ref={ref} class={`pageview relative min-h-0 rounded-sm ${all ? '' : 'overflow-hidden bg-(--paper) shadow-[0_0_0_1px_rgb(20_24_26/0.12),0_0.15rem_0.6rem_rgb(20_24_26/0.18)]'}`}>
    <div class={`absolute bg-(--paper) ${all ? 'shadow-[0_4px_18px_rgb(20_24_26/0.18)]' : ''}`} style={{ left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${width / ratio}px` }}>
      {match ? <CoveredPage id={id} page={page} full match={match} alt={`Page ${page}`} ratio={setRatio} /> :
        <Picture class="block size-full" first src={transport.image(id, page, 'full')} alt={`Page ${page}`} onLoad={({ currentTarget: img }) => setRatio(img.naturalWidth / img.naturalHeight)} />}
      {picks.map((pick, i) => choose && pick.value ?
        <button key={i} class={`${spot} ${pickable}`} aria-pressed={pick === value} aria-label={hide(pick.value, true)}
          style={box(pick.place!)} onClick={() => choose({ value: pick.value!, place: pick.place })} /> :
        <i key={i} class={`${spot} ${marked} rounded-[6px]`} style={box(pick.place!)} />)}
    </div>
  </div>;
}
