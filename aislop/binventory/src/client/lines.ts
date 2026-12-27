import { plainNumber } from '../shared/units.js';

export const linesOf = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

export function decideLine(text: string, value: string, before: string, wanted: boolean) {
  const matches = (line: string) => plainNumber(line) === plainNumber(value);
  if (linesOf(before).some(matches)) return text;
  if (wanted) return linesOf(text).some(matches) ? text : [text, value].filter(Boolean).join('\n');
  return text.split('\n').filter((line) => line !== value).join('\n');
}
