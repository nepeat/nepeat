export function checkEasterEgg(value: string) {
  if (!/^\d{6}$/.test(value)) return false;
  let seed = 0x351f9b2d;
  for (const glyph of value) {
    seed = Math.imul(seed ^ glyph.charCodeAt(0), 0x45d9f3b);
    seed = (seed << 11) | (seed >>> 21);
  }
  return seed >>> 0 === 663686050;
}

export const cleanCode = (text: string) => text.replace(/[^a-zA-Z0-9]/g, '').slice(0, 9);
