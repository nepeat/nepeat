import { createContext, type ComponentChildren, type CSSProperties } from 'preact';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Span } from './matches.js';
import { animate, scatter, standard, type Appearance } from './looks.js';
import './cover.css';

export type Match = (text: string) => Span[];
export const Redaction = createContext<Match | undefined>(undefined);

export const Style = createContext(standard);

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
    enable(!el.closest('button, a, .entry, .cover, .slip'));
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
  return <span ref={ref} class={`dust${style ? ' on-image' : ''}${open ? ' parting' : ''}`}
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
    {style && <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true"><rect width="1" height="1" fill="white" /></svg>}
    {replacement ? <span class="instead">{replacement}</span> : <>
      <span class="veil" aria-hidden="true" style={original || preview ? {
        width: `${preview ? 6 : Math.min(32, Math.max(1.5, Array.from(original!).length * .51))}em`,
      } : undefined} />
      {appearance.look !== 'Plain blur' && <canvas aria-hidden="true" ref={canvas} />}
    </>}
    {open && original && <span class="uncovered">{original}</span>}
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
