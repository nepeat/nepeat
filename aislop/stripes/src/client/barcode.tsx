import { encode128, widths128 } from '../barcode/code128.js';

const QUIET = 10;

/** A Code 128 as black on white, also in the dark look, so that a scanner reads it from the screen. */
export function Barcode({ text, setting = false, label, height = 40 }: { text: string; setting?: boolean; label?: string; height?: number }) {
  const widths = widths128(encode128(text, setting));
  const width = widths.reduce((sum, one) => sum + one, 0) + 2 * QUIET;
  let at = QUIET;
  let path = '';
  widths.forEach((one, index) => {
    if (index % 2 === 0) path += `M${at} 0h${one}v${height}h-${one}z`;
    at += one;
  });
  return <svg class="barcode" viewBox={`0 -4 ${width} ${height + 8}`} width={width * 2} role="img" aria-label={label ?? `Barcode ${text}`} shape-rendering="crispEdges" data-code={text}>
    <rect y="-4" width={width} height={height + 8} fill="#fff" />
    <path d={path} fill="#000" />
  </svg>;
}
