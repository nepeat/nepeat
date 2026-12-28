import { FONT } from '../../shared/picture.js';
import { householdId, inCurrentHousehold } from '../account-storage.js';

export * from '../../shared/picture.js';

async function privateFont() {
  if (householdId !== '1') return;
  const response = await fetch(inCurrentHousehold('/api/print/font'), { signal: AbortSignal.timeout(3000) });
  if (!response.ok) return;
  const face = new FontFace('Label code', await response.arrayBuffer(), { weight: '700' });
  document.fonts.add(await face.load());
}

let loading: Promise<unknown> | undefined;
export function loadFonts() {
  return loading ??= Promise.all([
    ...[600, 700].map((weight) => document.fonts.load(`${weight} 60px ${FONT}`)),
    privateFont().catch(() => undefined),
  ]);
}
