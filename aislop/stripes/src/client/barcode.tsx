import { bars128, path128 } from '../barcode/svg.js';

/** A Code 128 as black on white, also in the dark look, so that a scanner reads it from the screen. */
export function Barcode({ text, setting = false, label, height = 40, module, class: more = '' }: { text: string; setting?: boolean; label?: string; height?: number; /** Millimetres, for paper. */ module?: number; class?: string }) {
  const code = bars128(text, setting);
  return <svg class={`barcode block h-auto max-w-full rounded-sm ${more}`} viewBox={`0 -4 ${code.width} ${height + 8}`} width={module ? `${(code.width * module).toFixed(2)}mm` : code.width * 2} role="img" aria-label={label ?? `Barcode ${text}`} shape-rendering="crispEdges" data-code={text}>
    <rect y="-4" width={code.width} height={height + 8} fill="#fff" />
    <path d={path128(code, height)} fill="#000" />
  </svg>;
}
