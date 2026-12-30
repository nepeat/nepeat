import type { ComponentChildren } from 'preact';

export const paths = {
  back: 'M20 12H4m7-7-7 7 7 7',
  find: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM15.5 15.5 21 21',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3zM8 13a4 4 0 1 0 8 0 4 4 0 0 0-8 0',
  add: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'M5 12.500l4.500 4.500L19 7.500',
  some: 'M6 12h12',
  chevron: 'M9 5l7 7-7 7',
  bin: 'M3 5h18v4H3zM4.500 9l1.200 11h12.600L19.500 9M9.500 13h5',
  asset: 'M4 5h16v11H4zM9 20h6M12 16v4',
  paper: 'M5 3h9l5 5v13H5zM14 3v5h5M8 12h8M8 16h5',
  calendar: 'M4 6h16v14H4zM4 10.500h16M8 3v4M16 3v4',
  filter: 'M3 6h18M7 12h10M10 18h4',
  list: 'M4 6h.01M4 12h.01M4 18h.01M9 6h12M9 12h12M9 18h12',
  drop: 'M12 3v11M7 9.500l5 5 5-5M4 15v5h16v-5',
};

export function Glyph({ path, label, children, ...attributes }: {
  path: string;
  label?: string;
  children?: ComponentChildren;
  [key: `data-${string}`]: string | undefined;
}) {
  return <svg class="icon" viewBox="0 0 24 24" {...attributes} role={label ? 'img' : undefined} aria-hidden={label ? undefined : 'true'}>
    {label && <title>{label}</title>}
    <path d={path} />
    {children}
  </svg>;
}
