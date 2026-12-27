export const STARTER_KINDS = ['Manual', 'Paper'];
export const MAX_KIND = 40;

export function labelKey(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ')
    .replace(/([^aeiou])ies$/, '$1y')
    .replace(/(ch|sh|ss|x|z)es$/, '$1')
    .replace(/(?<=[a-z])(?<![siu])s$/, '');
}

export function knownKind(name: string, kinds: readonly string[]): string | undefined {
  const key = labelKey(name);
  return kinds.find((kind) => labelKey(kind) === key);
}
