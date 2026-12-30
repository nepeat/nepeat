import { shortest128, widths128 } from './code128.js';

/** Light margin on each side, in modules. */
export const QUIET = 10;

export interface Bars {
  /** In modules, the quiet zones included. */
  width: number;
  /** Start and width of every bar, in modules. */
  bars: [number, number][];
}

export function bars128(text: string, setting = false): Bars {
  const bars: [number, number][] = [];
  let at = QUIET;
  widths128(shortest128(text, setting)).forEach((one, index) => {
    if (index % 2 === 0) bars.push([at, one]);
    at += one;
  });
  return { width: at + QUIET, bars };
}

export const path128 = ({ bars }: Bars, height: number) => bars.map(([at, one]) => `M${at} 0h${one}v${height}h-${one}z`).join('');

/** A whole SVG file, black on white, with a module of `module` millimetres. */
export function svg128(text: string, setting = true, module = 0.5, height = 40): string {
  const code = bars128(text, setting);
  const tall = height + 8;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -4 ${code.width} ${tall}" width="${(code.width * module).toFixed(2)}mm" height="${(tall * module).toFixed(2)}mm" shape-rendering="crispEdges">`
    + `<rect y="-4" width="${code.width}" height="${tall}" fill="#fff"/><path d="${path128(code, height)}" fill="#000"/></svg>`;
}
