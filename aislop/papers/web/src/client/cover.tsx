import { createContext, type ComponentChildren, type CSSProperties } from 'preact';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Span } from './matches.js';
import { animate, scatter, standard, type Appearance } from './looks.js';
import './cover.css';

export type Match = (text: string) => Span[];
export const Redaction = createContext<Match | undefined>(undefined);

export const Style = createContext(standard);

const strokes = "before:absolute before:inset-x-[2%] before:inset-y-[10%] before:bg-[repeating-linear-gradient(100deg,currentColor_0_.14em,transparent_.14em_.3em,currentColor_.3em_.48em,transparent_.48em_.57em)] " +
  "before:opacity-65 before:[filter:blur(var(--blur))] before:content-[''] print:[print-color-adjust:exact]";
const fades = 'motion-safe:[transition:opacity_.35s_ease-out] print:transition-none';

export function Dust({ original, style, replacement, preview, still = false }: {
  original?: string; style?: CSSProperties; replacement?: string; preview?: Appearance; still?: boolean;
}) {
  const ref = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const settings = useContext(Style);
  const appearance = preview ?? settings;
  const [open, show] = useState(false);
  const [interactive, enable] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current!;
    enable(!el.closest('button, a, .cover, .slip') && !el.closest('.entry, dialog')?.matches('.entry'));
    if (canvas.current) return animate(canvas.current, appearance, still, !!style);
  }, [appearance, still, !!style, replacement]);
  function toggle(next: boolean, x?: number, y?: number) {
    scatter(ref.current!, next, x, y);
    show(next);
  }
  useEffect(() => {
    if (!open) return;
    const close = () => toggle(false);
    const timer = appearance.back ? setTimeout(close, appearance.back * 1000) : undefined;
    window.addEventListener('blur', close);
    document.addEventListener('visibilitychange', close);
    window.addEventListener('popstate', close);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('blur', close);
      document.removeEventListener('visibilitychange', close);
      window.removeEventListener('popstate', close);
    };
  }, [open, appearance.back]);
  const gone = open ? 'opacity-0 print:opacity-100' : '';
  const veil = style ? 'absolute inset-0 size-full' : open ? 'absolute inset-0 h-full print:relative print:h-[.94em]' : 'relative h-[.94em]';
  return <span ref={ref} class={`dust max-w-full leading-none ${interactive ? 'pointer-events-auto cursor-pointer touch-manipulation' : 'pointer-events-none'} ${
    style ? 'on-image absolute overflow-hidden text-[#263032] [container-type:size] in-[.leaf]:z-1' : 'relative inline-block rounded-[.3em] align-baseline'} ${open ? 'parting' : ''}`}
    role={interactive ? 'button' : undefined} tabIndex={interactive ? 0 : undefined}
    aria-hidden={preview ? true : undefined} aria-label={preview ? undefined : open ? original || 'Cover again' : replacement || 'Redacted'}
    style={{ ...style, '--blur': `${appearance.blur}px` }}
    onClick={interactive ? e => {
      const bounds = e.currentTarget.getBoundingClientRect();
      toggle(!open, e.clientX - bounds.left, e.clientY - bounds.top);
    } : undefined}
    onBlur={() => toggle(false)} onKeyDown={e => {
      if (interactive && !e.repeat && [' ', 'Enter'].includes(e.key)) {
        e.preventDefault();
        toggle(!open);
      }
    }}>
    {style && <svg class={`absolute inset-0 size-full ${gone} ${open ? fades : ''}`} viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true"><rect width="1" height="1" fill="white" /></svg>}
    {replacement ? <span class={`absolute inset-0 grid size-full place-content-center font-condensed text-[length:min(78cqh,18cqw)] leading-none font-semibold whitespace-nowrap ${gone}`}>{replacement}</span> : <>
      <span class={`${veil} inline-block max-w-full rounded-[inherit] align-[-.08em] ${strokes} ${gone} ${open ? fades : ''}`} aria-hidden="true" style={original || preview ? {
        width: `${preview ? 6 : Math.min(32, Math.max(1.5, Array.from(original!).length * .51))}em`,
      } : undefined} />
      {appearance.look !== 'Plain blur' && <canvas class="pointer-events-none absolute -top-[14px] -left-[14px] size-[calc(100%+28px)]" aria-hidden="true" ref={canvas} />}
    </>}
    {open && original && <span class="uncovered print:hidden!">{original}</span>}
  </span>;
}

export function useRedaction() {
  const match = useContext(Redaction);
  function hide(value: string | undefined, plain: true): string;
  function hide(value: string | undefined, plain?: false): ComponentChildren;
  function hide(value = '', plain = false) {
    const hits = match?.(value);
    if (!hits?.length) return value;
    const parts: ComponentChildren[] = [];
    let at = 0;
    for (const { start, end, replacement } of hits) {
      parts.push(value.slice(at, start));
      parts.push(replacement !== '████' ? replacement : plain ? 'Redacted' :
        <Dust key={`${start}:${value}`} original={value.slice(start, end)} />);
      at = end;
    }
    parts.push(value.slice(at));
    return plain ? parts.join('') : parts;
  }
  return { match, hide };
}
