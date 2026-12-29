export function checkEasterEgg(value: string) {
  if (!/^\d{6}$/.test(value)) return false;
  let seed = 0x351f9b2d;
  for (const glyph of value) {
    seed = Math.imul(seed ^ glyph.charCodeAt(0), 0x45d9f3b);
    seed = (seed << 11) | (seed >>> 21);
  }
  return seed >>> 0 === 663686050;
}

/** What was typed or pasted: a code, with or without the spaces that the app shows in it, or a text with the link in it. */
export function codeIn(text: string, origin: string): string {
  const [, linked] = text.split(`${origin}/auth/invite#`);
  return linked === undefined ? text.replace(/\s/g, '') : linked.replace(/%20|\s/g, '').slice(0, 9);
}

export const cleanCode = (text: string) => text.replace(/[^a-zA-Z0-9]/g, '').slice(0, 9);
