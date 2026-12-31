import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Layout, Line } from './covered-page.js';
import type { Match } from './cover.js';
import { redact, spots, type Spots } from './page-text.js';

type Cell = { line: number; text: string; sure: boolean; from: number; to: number };
/** What stands beside each other. `apart` is a gap on the page above it. */
type Row = { cells: Cell[]; apart: boolean };

/** Below this a letter or two in a line are often wrong. */
const SURE = .95;

/** In columns of a font whose letters are all as wide. Chinese, Japanese and Korean ones take two. */
const wide = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/;
const columns = (text: string) => Array.from(text).reduce((sum, letter) => sum + (wide.test(letter) ? 2 : 1), 0);
const middle = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

/** The lines in the rows of the page, with places from 0 to 1 between the first letter and the last one. */
function arrange(lines: Line[]) {
  const edges = lines.map(({ quad }) => quad.map(([x]) => x));
  const left = Math.min(...edges.flat()), across = Math.max(...edges.flat()) - left || 1;
  const rows: (Row & { row?: number; heights: number[] })[] = [];
  lines.forEach((line, i) => {
    const xs = edges[i]!;
    const cell = { line: i, text: line.text, sure: line.sure >= SURE, from: (Math.min(...xs) - left) / across, to: (Math.max(...xs) - left) / across };
    const height = (line.quad[0][1] + line.quad[2][1]) / 2;
    const last = rows.at(-1);
    if (last && last.row === line.row && line.row !== undefined) {
      last.cells.push(cell);
      last.heights.push(height);
    } else rows.push({ row: line.row, cells: [cell], heights: [height], apart: false });
  });
  // On a crooked photo only the ends that are nearest to each other tell how far two rows are apart.
  const steps = rows.map(({ heights }, i) => i ? Math.min(...heights.flatMap(y => rows[i - 1]!.heights.map(before => Math.abs(y - before)))) : 0);
  const usual = middle(steps.slice(1)) ?? 0;
  rows.forEach((row, i) => { row.apart = steps[i]! > 1.6 * usual; });
  const letter = middle(rows.flatMap(({ cells }) => cells).map(({ text, from, to }) => (to - from) / Math.max(1, columns(text))).filter(Boolean));
  return { rows: rows as Row[], width: letter && Math.ceil(1.1 / letter) };
}

export const sonnetLines = (text: string) => text.split(/\r?\n/).map(text => ({ text }));

function Words({ text, hits, now }: { text: string; hits: Spots[number]; now?: number }) {
  let at = 0;
  return <>{hits.map(({ hit, from, to }) => {
    const before = text.slice(at, from);
    at = to;
    return <>{before}<mark class={`hit p-0 ${hit === now ? 'now bg-[#ff9a3c]' : ''}`}>{text.slice(from, to)}</mark></>;
  })}{text.slice(at)}</>;
}

/** A line that goes on below hangs in, so that it is not taken for two. */
const line = 'read-line min-h-[1lh] pl-[1ch] -indent-[1ch]';
const long = 'whitespace-pre-wrap wrap-anywhere';
/** What takes no more columns than this stays together: a quantity, a price, a date. */
const SHORT = 12.5;

function Rows({ lines, hits, now }: { lines: Line[]; hits: Spots; now?: number }) {
  const { rows, width } = useMemo(() => arrange(lines), [lines]);
  const words = ({ line: n, text, sure }: Cell) =>
    <span class={sure ? '' : 'unsure underline decoration-warn decoration-dotted decoration-2 underline-offset-3'}><Words text={text} hits={hits[n]!} now={now} /></span>;
  return <div class="max-w-full" style={{ width: width && `${width}ch` }}>
    {rows.map(({ cells, apart }, i) => {
      const above = apart ? 'mt-3' : '';
      if (cells.length === 1) return <div key={i} class={`read-row ${above}`}>
        <div class={`${line} ${long}`} style={{ marginLeft: `max(0px, min(${100 * cells[0]!.from}%, 100% - ${columns(cells[0]!.text) + 1.5}ch))` }}>{words(cells[0]!)}</div>
      </div>;
      // Each cell begins where it does on the page as long as the ones beside it have room. When they have not, the long ones go on below.
      const sizes = cells.map(({ text }) => columns(text) + 1.1);
      const sum = (some: number[]) => some.reduce((a, b) => a + b, 0);
      const short = sum(sizes.filter(size => size <= SHORT)), rest = sum(sizes) - short;
      let start = 0;
      // Amounts end where they do on the page, so that they stand below each other whatever is before them.
      const last = cells.at(-1)!, atEnd = last.to > .8 && sizes.at(-1)! <= SHORT;
      const tracks = [`minmax(0,${(100 * cells[0]!.from).toFixed(1)}fr)`, ...cells.map(({ from }, i) => {
        start = Math.max(start, from);
        const least = sizes[i]! <= SHORT ? `${sizes[i]}ch` : `max(${SHORT}ch, min(${sizes[i]}ch, (100% - ${short}ch) * ${(sizes[i]! / rest).toFixed(3)}))`;
        return `minmax(${least},${Math.max(.1, 100 * ((cells[i + 1]?.from ?? (atEnd ? last.to : 1)) - start)).toFixed(1)}fr)`;
      }), atEnd ? `max(0px, min(${(100 * (1 - last.to)).toFixed(1)}%, 100% - ${sum(sizes)}ch))` : ''];
      return <div key={i} class={`read-row grid ${above}`} style={{ gridTemplateColumns: tracks.join(' ') }}>
        <i />
        {cells.map((cell, n) => <div key={cell.line} class={`${line} ${sizes[n]! <= SHORT ? 'whitespace-pre' : long} ${cell !== last ? 'pr-[1ch]' : atEnd ? 'text-right' : ''}`}>{words(cell)}</div>)}
      </div>;
    })}
  </div>;
}

/** Cells of a row with a tab between them, for a table elsewhere. */
function joined(lines: { row?: unknown; text: string }[]) {
  return lines.map(({ row, text }, i) => (i ? row !== undefined && lines[i - 1]!.row === row ? '\t' : '\n' : '') + text).join('');
}

/** What is selected in here, or nothing when it is somewhere else. A browser would put each cell of a row on a line of its own. */
export function selectedText(selection: Selection | null) {
  if (!selection?.rangeCount || !document.querySelector('.read-line')) return;
  const range = selection.getRangeAt(0);
  return joined([...document.querySelectorAll('.read-line')].filter(node => range.intersectsNode(node)).map(node => {
    const part = document.createRange();
    part.selectNodeContents(node);
    if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
    return { row: node.parentElement, text: part.toString() };
  }));
}

function Copy({ text }: { text: string }) {
  const [said, say] = useState('');
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => say(''), 2000);
    return () => clearTimeout(timer);
  }, [said]);
  return <button class="ml-auto min-h-touch min-w-[5.5rem] px-3 py-2" aria-live="polite" onClick={() =>
    void navigator.clipboard.writeText(text).then(() => say('Copied'), () => say('Not copied'))}>{said || 'Copy'}</button>;
}

/** The text of one page. `state` stands there instead while there is none. `shown` runs when other words or hits are there. */
export function TextPage({ page, layout, state, match, sonnet, choose, query, now, height, shown }: {
  /** Absent when there is only one. */
  page?: number; layout?: Layout; state: string; match?: Match; sonnet: boolean; choose: (sonnet: boolean) => void;
  query: string; now?: number; height: (height: number) => void; shown: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const isSonnet = sonnet && layout?.sonnet !== undefined;
  const own = useMemo(() => layout?.lines && redact(layout.lines, match), [layout, match]);
  const other = useMemo(() => layout?.sonnet === undefined ? undefined : redact(sonnetLines(layout.sonnet), match), [layout, match]);
  const lines = isSonnet ? other : own;
  const hits = useMemo(() => lines && spots(lines.map(line => line.text), query), [lines, query]);
  useLayoutEffect(() => {
    const node = ref.current!;
    const measure = () => height(node.offsetHeight);
    measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(node);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
  useLayoutEffect(shown, [hits, now]);
  const isEmpty = !lines?.some(line => line.text.trim());
  return <div ref={ref} class="rounded-md bg-surface p-3">
    <div class="flex min-h-touch flex-wrap items-center gap-2 select-none">
      {page && <b class="font-condensed text-lg font-semibold">Page {page}</b>}
      {layout?.sonnet !== undefined ? <div class="readers flex rounded-md bg-ground [&>button]:min-h-touch [&>button]:bg-transparent [&>button]:px-3 [&>button]:py-2 [&>button[aria-pressed=true]]:bg-ink" role="group" aria-label={page ? `Read by, page ${page}` : 'Read by'}>
        <button aria-pressed={!isSonnet} onClick={() => choose(false)}>Reader</button>
        <button aria-pressed={isSonnet} onClick={() => choose(true)}>Sonnet</button>
      </div> : sonnet && lines && <span class="text-quiet">Reader</span>}
      {!isEmpty && <Copy text={isSonnet ? lines!.map(line => line.text).join('\n') : joined(own!)} />}
    </div>
    {isEmpty ? <p class="m-0 py-3 text-quiet select-none">{lines ? 'No text' : state}</p> :
      <div class="text-lines mt-3 cursor-text overflow-x-auto font-mono text-xs leading-normal @min-[50rem]:text-sm select-text">
        {isSonnet ? lines!.map(({ text }, i) => <div key={i} class={`${line} ${long}`}><Words text={text} hits={hits![i]!} now={now} /></div>) :
          <Rows lines={own!} hits={hits!} now={now} />}
      </div>}
  </div>;
}
