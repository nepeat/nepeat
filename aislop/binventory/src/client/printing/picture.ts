import { CODE_FONT, FONT } from '../../shared/picture.js';
import { CODE_ONLY_LENGTH } from '../../shared/printing.js';

export * from '../../shared/picture.js';

export async function loadFonts(length: number) {
  await Promise.all([600, 700].map((weight) => document.fonts.load(`${weight} 60px ${FONT}`)));
  if (length === CODE_ONLY_LENGTH) await document.fonts.load(`700 60px ${CODE_FONT}`).catch(() => undefined);
}
