import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api } from './api.js';
import { Dust, type Match } from './cover.js';
import { useLoad } from './hooks.js';

type Point = [number, number];
export type Line = { text: string; quad: [Point, Point, Point, Point]; sure: number; edges: number[] };
export type Layout = {
  /** Absent when only the lines were asked for. */
  image?: string;
  mime?: 'image/svg+xml';
  /** Absent while the page is not read. */
  lines?: Line[];
};

export function between(a: Point, b: Point, t: number): Point {
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
}

function expand(a: Point, b: Point, c: Point): Point {
  const away = (p: Point) => -.003 / Math.max(.003, Math.hypot(p[0] - a[0], p[1] - a[1]));
  const u = between(a, b, away(b)), v = between(a, c, away(c));
  return [u[0] + v[0] - a[0], u[1] + v[1] - a[1]];
}

/** Where these corners are on the page, for an element that covers just them. */
export function shape(points: Point[]) {
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const left = Math.min(...xs), top = Math.min(...ys);
  const width = Math.max(...xs) - left, height = Math.max(...ys) - top;
  const polygon = points.map(([x, y]) => `${100 * (x - left) / width}% ${100 * (y - top) / height}%`).join(',');
  return { left: `${left * 100}%`, top: `${top * 100}%`, width: `${width * 100}%`, height: `${height * 100}%`,
    clipPath: `polygon(${polygon})` };
}

export function covers(lines: Line[], match: Match) {
  const spans = match(lines.map(line => line.text).join(' '));
  let offset = 0, first = 0;
  return lines.flatMap(({ text, quad: [a, b, c, d], edges }) => {
    const from = offset;
    const to = from + text.length;
    offset = to + 1;
    const masks = [];
    while (first < spans.length && spans[first]!.end <= from) first++;
    if (first >= spans.length || spans[first]!.start >= to) return [];
    const positions = new Map<number, number>();
    let index = 0, scalar = 0;
    for (const letter of text) {
      positions.set(index, scalar++);
      index += letter.length;
    }
    positions.set(index, scalar);
    for (let i = first; i < spans.length && spans[i]!.start < to; i++) {
      const { start, end, replacement } = spans[i]!;
      const l = edges[positions.get(start - from) ?? 0] ?? 0;
      // The reader puts the end of a word too early, so the space after it is covered too.
      const r = edges[(positions.get(end - from) ?? scalar) + (text[end - from] === ' ' ? 1 : 0)] ?? 1;
      const corners = r > l ? [between(a, b, l), between(a, b, r), between(d, c, r), between(d, c, l)] : [a, b, c, d];
      const points = corners.map((point, i) => expand(point, corners[(i + 1) % 4]!, corners[(i + 3) % 4]!));
      masks.push({ style: shape(points), replacement: replacement === '████' ? undefined : replacement });
    }
    return masks;
  });
}

export function CoveredPage({ id, page, full, original, match, alt, ratio, unread = false, failed, lines }: {
  id: string; page: number; full?: boolean; original?: boolean; match: Match; alt: string; ratio: (n: number) => void;
  unread?: boolean; failed?: () => void; lines?: (lines: Line[]) => void;
}) {
  const slot = useRef<HTMLSpanElement>(null);
  const [near, set] = useState(!!full);
  useEffect(() => {
    if (near) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) set(true);
    }, { rootMargin: '150px' });
    observer.observe(slot.current!);
    return () => observer.disconnect();
  }, [near]);
  const key = `${encodeURIComponent(id)}/pages/${page}/layout?size=${full ? 'full' : 'thumb'}${original ? '&original=true' : ''}`;
  const [tries, retry] = useState(0);
  const answer = useLoad(near ? key : undefined, unread ? -1 - tries : tries, api.layout);
  useEffect(() => {
    if (!answer || answer.data?.lines && !answer.error) return;
    const again = () => retry(n => n + 1);
    window.addEventListener('online', again);
    window.addEventListener('focus', again);
    return () => {
      window.removeEventListener('online', again);
      window.removeEventListener('focus', again);
    };
  }, [answer]);
  const layout = answer?.data;
  useLayoutEffect(() => { if (layout?.lines) lines?.(layout.lines); }, [layout]);
  const bars = useMemo(() => layout?.lines && covers(layout.lines, match), [layout, match]);
  const [broken, setBroken] = useState<Layout>();
  const isMissing = !!answer && (!layout || layout === broken);
  useEffect(() => { if (isMissing) failed?.(); }, [isMissing]);
  if (!layout || isMissing) return <span ref={slot} class="missing">{!answer ? '…' : unread ? 'Not read yet' : 'Page unavailable'}</span>;
  return <>
    <img src={`data:${layout.mime ?? 'image/jpeg'};base64,${layout.image}`} alt={alt} draggable={false}
      onLoad={({ currentTarget: img }) => ratio(img.naturalWidth / img.naturalHeight)} onError={() => setBroken(layout)} />
    {bars?.map(({ style, replacement }, i) => <Dust key={`${key}:${i}`} style={style} replacement={replacement} />)}
  </>;
}
