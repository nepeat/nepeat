import { qr, type Level } from '../barcode/qr.js';

const QUIET = 4;

export function Qr({ text, level, label }: { text: string; level?: Level; label?: string }) {
  const rows = qr(text, level);
  const size = rows.length + 2 * QUIET;
  const path = rows.map((row, y) => row.map((on, x) => on ? `M${x + QUIET} ${y + QUIET}h1v1h-1z` : '').join('')).join('');
  return <svg class="block h-auto max-w-full rounded-sm" viewBox={`0 0 ${size} ${size}`} width={size * 5} height={size * 5} role="img" aria-label={label ?? 'QR code'} shape-rendering="crispEdges">
    <rect width={size} height={size} fill="#fff" />
    <path d={path} fill="#000" />
  </svg>;
}
