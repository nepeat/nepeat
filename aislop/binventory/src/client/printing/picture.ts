import { FONT } from '../../shared/picture.js';
import { householdId, inCurrentHousehold } from '../account-storage.js';

export * from '../../shared/picture.js';

async function privateFont() {
  if (householdId !== '1') return;
  const response = await fetch(inCurrentHousehold('/api/print/font'), { signal: AbortSignal.timeout(3000) });
  if (response.status === 404) return;
  if (!response.ok) throw new Error('The label font did not arrive');
  const face = new FontFace('Label code', await response.arrayBuffer(), { weight: '700' });
  document.fonts.add(await face.load());
}

let loading: Promise<unknown> | undefined;
/** The next label asks again for a font that did not arrive. */
export function loadFonts() {
  return loading ??= Promise.all([
    ...[600, 700].map((weight) => document.fonts.load(`${weight} 60px ${FONT}`)),
    privateFont().catch(() => { loading = undefined; }),
  ]);
}
