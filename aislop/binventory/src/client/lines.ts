import { plainNumber } from '../shared/units.js';

export const linesOf = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

const without = (text: string, value: string) => linesOf(text).filter((line) => plainNumber(line) !== plainNumber(value));

export const addLine = (text: string, value: string) => [...without(text, value), value].join('\n');
export const removeLine = (text: string, value: string) => without(text, value).join('\n');
