import { z } from 'zod';
import { isProductCode } from './label-rules.js';
import type { Extra } from './label-values.js';
import type { LabelCode } from './labels.js';
import { fullYear, type DateKind } from './lots.js';

const MONTHS = 'january february march april may june july august september october november december'.split(' ');
const calendarDate = z.iso.date();

export function stickerUpc(text: string): string | null {
  const digits = /^(?:92|\(92\)|\]C192)00(\d{11})0\d{4}$/.exec(text)?.[1];
  if (!digits) return null;
  const sum = [...digits].reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 1 : 3), 0);
  return digits + ((10 - sum % 10) % 10);
}

function packageDate(year: string, month: string, day?: string): string | null {
  if (!/^(?:\d{2}|\d{4})$/.test(year)) return null;
  if (year.length === 2) year = String(fullYear(Number(year)));
  if (!/^\d{1,2}$/.test(month)) {
    const name = month.toLowerCase().replace(/^sept$/, 'sep');
    month = String(1 + MONTHS.findIndex((full) => full === name || full.slice(0, 3) === name));
  }
  const partial = `${year}-${month.padStart(2, '0')}`;
  const full = `${partial}-${(day ?? '1').padStart(2, '0')}`;
  const latest = new Date();
  latest.setUTCFullYear(latest.getUTCFullYear() + 10);
  if (full > latest.toISOString().slice(0, 10)) return null;
  return calendarDate.safeParse(full).success ? (day === undefined ? partial : full) : null;
}

function printedDates(printed: string): string[] {
  const [first, second, third, more] = printed.split(/[\s.,/-]+/);
  if (!first || !second || more !== undefined) return [];
  const choices = [];
  if (/^\d{4}$/.test(first)) choices.push(packageDate(first, second, third));
  else if (third !== undefined) {
    choices.push(packageDate(third, first, second), packageDate(third, second, first));
    // 26.11.08 can begin with the year. For 11/08/26 that would be a package from 2011.
    if (/^\d\d$/.test(first) && fullYear(Number(first)) >= new Date().getFullYear() - 5) choices.push(packageDate(first, second, third));
  }
  else if (/^\d{4}$/.test(second)) choices.push(packageDate(second, first));
  return [...new Set(choices.filter((date) => date !== null))];
}

export function readPrintedDate(printed: string, kind: DateKind): Extra[] {
  const dates = printedDates(printed);
  const origin = `Claude read “${printed}”. ${dates.length > 1 ? 'Which date does it mean?' : 'Check the date on the package.'}`;
  return dates.map((date) => ({ field: 'packageDate', value: `${kind}:${date}`, origin }));
}

const GS = '\u001d';
const AIM = /^\](?:C1|d2|Q3|e0)/;
const FIXED: Record<string, number> = { '00': 18, '01': 14, '02': 14, '11': 6, '12': 6, '13': 6, '15': 6, '16': 6, '17': 6, '20': 2 };

export function readGs1({ text, format, gs1 }: Pick<LabelCode, 'text' | 'format' | 'gs1'>): Extra[] {
  if (/^(?:EAN|UPC)/.test(format)) return [];
  const raw = text.replace(AIM, '');
  const marked = gs1 || raw !== text || raw.includes(GS) || raw.startsWith('(');
  if (!marked && (isProductCode(raw) || !/^(?:01\d{14}|(?:15|17)\d{6})/.test(raw))) return [];
  const data = raw.startsWith('(') ? raw.replace(/\s*\((\d{2,4})\)\s*/g, `${GS}$1`) : raw;
  const found = new Map<string, Extra>();
  for (let part of data.split(GS)) {
    while (part) {
      const ai = part.slice(0, 2);
      const origin = `From GS1 barcode (${ai}). Check the package.`;
      if (ai === '10') {
        const lot = part.slice(2);
        if (/^[!-~]{1,20}$/.test(lot)) found.set(ai, { field: 'lotNumber', value: lot, origin });
        break;
      }
      const width = FIXED[ai];
      if (!width) {
        if (!marked) return [];
        break;
      }
      const digits = part.slice(2, 2 + width);
      if (digits.length !== width || !/^\d+$/.test(digits)) break;
      if (ai === '15' || ai === '17') {
        const day = digits.slice(4);
        const date = packageDate(digits.slice(0, 2), digits.slice(2, 4), day === '00' ? undefined : day);
        const kind = ai === '15' ? 'best_by' : 'expires';
        if (date) found.set(ai, { field: 'packageDate', value: `${kind}:${date}`, origin });
      }
      part = part.slice(2 + width);
    }
  }
  return [...found.values()];
}
