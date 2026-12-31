import { Fragment, type RefObject } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { between, shape, type Line } from './covered-page.js';
import type { Match } from './cover.js';


/** Lines as they can be read on the page: with redaction on, what is covered is not in the text either. */
export function redact<T extends { text: string; edges?: number[] }>(lines: T[], match?: Match): T[] {
  if (!match) return lines;
  const spans = match(lines.map(line => line.text).join(' '));
  let offset = 0, first = 0;
  return lines.map(line => {
    const from = offset;
    const to = from + line.text.length;
    offset = to + 1;
    while (first < spans.length && spans[first]!.end <= from) first++;
    if (first >= spans.length || spans[first]!.start >= to) return line;
    let text = '', index = from, span = first;
    const edges: number[] = [];
    const letters = Array.from(line.text);
    for (let i = 0; i < letters.length;) {
      while (span < spans.length && spans[span]!.end <= index) span++;
      const hidden = spans[span];
      const start = i;
      if (!hidden || index < hidden.start) {
        index += letters[i]!.length;
        text += letters[i++];
        edges.push(line.edges?.[start] ?? 0);
        continue;
      }
      while (i < letters.length && index < hidden.end) index += letters[i++]!.length;
      const instead = Array.from(hidden.replacement);
      const left = line.edges?.[start] ?? 0, right = line.edges?.[i] ?? 1;
      instead.forEach((letter, n) => {
        text += letter;
        edges.push(left + (right - left) * n / instead.length);
      });
    }
    return { ...line, text, edges: line.edges && [...edges, 1] };
  });
}

/** Text without case, accents and doubled spaces. `at` leads back from each of its letters, when they are not the same. */
export interface Folded { text: string; at?: number[] }

export function fold(text: string): Folded {
  if (!/[^\x00-\x7f]|\s\s|[\t\n]/.test(text)) return { text: text.toLowerCase() };
  let folded = '';
  const at: number[] = [];
  let index = 0;
  for (const letter of text) {
    const plain = /\s/.test(letter) ? folded.endsWith(' ') ? '' : ' ' :
      letter.normalize('NFKD').toLowerCase().replace(/[\p{M}\u00ad]/gu, '')
        .replace(/[‘’]/g, '\'').replace(/[“”]/g, '"').replace(/\p{Pd}/gu, '-');
    folded += plain;
    for (let i = 0; i < plain.length; i++) at.push(index);
    index += letter.length;
  }
  at.push(index);
  return { text: folded, at };
}

export const wanted = (query: string) => fold(query.trim()).text;
export const whole = (lines: string[]) => lines.join(' ');

/** Where `query` stands, as start and end in the text that was folded. */
export function find({ text, at }: Folded, query: string) {
  const hits: [number, number][] = [];
  if (!query) return hits;
  for (let from = text.indexOf(query); from >= 0; from = text.indexOf(query, from + query.length)) {
    const to = from + query.length;
    hits.push(at ? [at[from]!, Math.max(at[to]!, at[to - 1]! + 1)] : [from, to]);
  }
  return hits;
}

/** For each line the parts of it that are found, and which hit they belong to. */
export type Spots = { hit: number; from: number; to: number }[][];

export function spots(lines: string[], query: string): Spots {
  const hits = find(fold(whole(lines)), query);
  let offset = 0, first = 0;
  return lines.map(text => {
    const from = offset;
    const to = from + text.length;
    offset = to + 1;
    const found = [];
    while (first < hits.length && hits[first]![1] <= from) first++;
    for (let i = first; i < hits.length && hits[i]![0] < to; i++) {
      found.push({ hit: i, from: Math.max(0, hits[i]![0] - from), to: Math.min(text.length, hits[i]![1] - from) });
    }
    return found;
  });
}

export type Hit = ReturnType<typeof shape>[];

/** The boxes of each hit on a page. One that goes on in the next line has two. */
export function locate(lines: Line[], query: string): Hit[] {
  const boxes: Hit[] = [];
  for (const [n, found] of spots(lines.map(line => line.text), query).entries()) {
    const { text, quad: [a, b, c, d], edges } = lines[n]!;
    for (const { hit, from, to } of found) {
      const box = boxes[hit] ??= [];
      const edge = (index: number) => edges[Array.from(text.slice(0, index)).length] ?? 1;
      const [l, r] = [edge(from), edge(to)];
      if (r > l) box.push(shape([between(a, b, l), between(a, b, r), between(d, c, r), between(d, c, l)]));
    }
  }
  return boxes;
}

const WIDTH = 1000;
const layer = 'absolute top-0 left-0 origin-top-left cursor-default overflow-hidden text-transparent select-text transition-none [-webkit-text-size-adjust:none] [text-size-adjust:none] ' +
  '**:transition-none selection:bg-[rgb(38_110_220/0.32)] selection:text-transparent';
const row = 'absolute z-1 origin-top-left cursor-text whitespace-pre [direction:ltr] [font-kerning:none] [font-variant-ligatures:none] [unicode-bidi:bidi-override]';
let pen: CanvasRenderingContext2D | undefined;

function count(text: string) {
  return /[\p{M}\u200d]/u.test(text) ? Array.from(new Intl.Segmenter().segment(text)).length : Array.from(text).length;
}

/** The words of a line in a font of the browser, each as wide as it is on the picture. */
function words({ text, edges }: Line, length: number, size: number) {
  if (!pen) {
    pen = document.createElement('canvas').getContext('2d')!;
    pen.font = '100px sans-serif';
    pen.fontKerning = 'none';
  }
  let at = 0;
  return text.match(/\S+\s*|\s+/g)?.map((word, i) => {
    const from = at;
    at += Array.from(word).length;
    const width = (edges[at]! - edges[from]!) * length;
    const spacing = (width - pen!.measureText(word).width * size / 100) / count(word);
    return <span key={i} style={{ letterSpacing: `${spacing.toFixed(3)}px` }}>{word}</span>;
  });
}

/** Text to select over the picture. It is laid out once at a fixed width, and only scaled when the page is. */
export function PageText({ lines, width, ratio }: { lines: Line[]; width: number; ratio: number }) {
  const height = WIDTH / ratio;
  const text = useMemo(() => lines.map((line, i) => {
    const [a, b, , d] = line.quad.map(([x, y]) => [x * WIDTH, y * height] as const) as [Point, Point, Point, Point];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const tall = Math.hypot(d[0] - a[0], d[1] - a[1]);
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const size = tall * .8;
    return <Fragment key={i}><div class={row} style={{
      left: `${a[0]}px`, top: `${a[1]}px`, width: `${length}px`, height: `${tall}px`, font: `${size}px/${tall}px sans-serif`,
      transform: Math.abs(angle) > .002 ? `rotate(${angle}rad)` : undefined,
    }}>{words(line, length, size)}</div><br /></Fragment>;
  }), [lines, height]);
  return <div class={`page-text ${layer}`} style={{ width: `${WIDTH}px`, height: `${height}px`, transform: `scale(${width / WIDTH})` }}>
    {text}<div class="page-text-end absolute inset-x-0 top-full bottom-0 cursor-default select-none [&.selecting]:top-0 [&.selecting]:select-text" />
  </div>;
}

type Point = readonly [number, number];

const lineOf = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest('.page-text > div, .read-line') ?? undefined;

/**
 * The pages from one end of the selection to the other. They have to stay, or it would jump.
 *
 * Between the lines a browser takes the end of the whole layer for the place under the pointer. So while something is
 * being selected an empty element lies behind the lines, which stands in the document beside the end that moves.
 */
export function useSelected(box: RefObject<HTMLElement | null>) {
  const [range, set] = useState<[number, number]>();
  useEffect(() => {
    let before: Range | undefined;
    let moved: HTMLElement | undefined;
    function release() {
      moved?.classList.remove('selecting');
      moved?.closest('.page-text')?.append(moved);
      moved = before = undefined;
    }
    function change() {
      const selection = document.getSelection();
      const now = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : undefined;
      const lines = now ? [lineOf(now.startContainer), lineOf(now.endContainer)] : [];
      const pages = lines.map(line => Number(box.current?.contains(line!) && line?.closest<HTMLElement>('.leaf')?.dataset['page']))
        .filter(Boolean);
      const from = pages[0], to = pages.at(-1);
      set(before => !from || !to ? undefined : before?.[0] === from && before[1] === to ? before : [from, to]);
      if (!now || !from) return release();
      const atStart = !!before && now.compareBoundaryPoints(Range.END_TO_END, before) === 0;
      const line = lines[atStart ? 0 : 1];
      const end = line?.parentElement!.querySelector<HTMLElement>('.page-text-end');
      if (line && end && line !== end) {
        if (moved && moved !== end) release();
        moved = end;
        end.classList.add('selecting');
        if (atStart) line.before(end);
        else line.after(end);
      }
      before = now.cloneRange();
    }
    document.addEventListener('selectionchange', change);
    document.addEventListener('pointerup', release);
    return () => {
      document.removeEventListener('selectionchange', change);
      document.removeEventListener('pointerup', release);
    };
  }, []);
  return range;
}
