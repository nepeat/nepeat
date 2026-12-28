import { z } from 'zod';
import { readFactoryLabel } from './label-rules.js';
import { MAX_CODES } from './label-values.js';
import { LABEL_FIELDS, type FactoryField, type LabelCode, type LabelField, type LabelFinding } from './labels.js';

export type ScriptCode = Pick<LabelCode, 'text' | 'format'>;

export interface Script {
  id: number;
  name: string;
  source: string;
  /** Barcodes to try the script on, one on each line. */
  sample: string;
  enabled: boolean;
}

export type ScriptField = Exclude<LabelField, FactoryField>;
type ScriptFinding = LabelFinding & { field: ScriptField };
export type Trial = { findings: ScriptFinding[] } | { problem: string; line?: number };

/** A script that was written for a confirmed label and is not saved yet. */
export type ScriptProposal = Pick<Script, 'name' | 'source' | 'sample'>;

export const MAX_SCRIPTS = 20;

const source = z.string().max(10_000).refine((text) => text.trim() !== '', 'Write a script first');
const sample = z.string().max(10_000).refine((value) => !readFactoryLabel(readSample(value)), 'Do not use a factory login as a sample');

export const scriptInput = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80),
  source,
  sample: sample.default(''),
  enabled: z.boolean().default(true),
});
export const trialInput = z.object({ source, sample });

/** A label with the values that a person confirmed for it. */
export const confirmedInput = z.object({
  codes: z.array(z.object({ text: z.string().min(1).max(4000), format: z.string().max(40) })).max(MAX_CODES),
  values: z
    .array(
      z.object({
        field: z.enum(LABEL_FIELDS),
        value: z.string().min(1).max(200),
      }),
    )
    .max(50),
});

export type ScriptInput = z.input<typeof scriptInput>;
export type TrialInput = z.input<typeof trialInput>;
export type ConfirmedInput = z.input<typeof confirmedInput>;

const FORMAT = /^(QRCode|MicroQRCode|DataMatrix|Aztec|PDF417|Code128|Code39(?:Std|Ext)?|Code93|Codabar|ITF|EAN13|EAN8|UPCA|UPCE): /;

/** Reads one barcode from each line. A line can start with a format, as in "DataMatrix: SN:0012345". */
export const readSample = (sample: string): ScriptCode[] =>
  sample
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => ({ text: line.replace(FORMAT, ''), format: FORMAT.exec(line)?.[1] ?? '' }));

export const writeSample = (codes: ScriptCode[]): string =>
  codes.map(({ text, format }) => (FORMAT.test(`${format}: `) ? `${format}: ${text}` : text)).join('\n');

export const FIELD_NAMES: Record<ScriptField, string> = {
  serialNumber: 'Serial number',
  assetTag: 'Asset tag',
  partNumber: 'Part number',
  vendor: 'Vendor',
  identifier: 'Other identifier',
  name: 'Name',
  model: 'Model',
};
const FIELDS = Object.keys(FIELD_NAMES).join(', ');
const MAX_LENGTH = 200;
const MAX_FINDINGS = 20;

const isField = (key: string): key is ScriptField => Object.hasOwn(FIELD_NAMES, key);

/** Checks what a script returned. Throws an error that the author of the script can act on. */
export function readFindings(returned: unknown, codes: ScriptCode[]): ScriptFinding[] {
  if (returned === null) return [];
  if (typeof returned !== 'object' || Array.isArray(returned)) {
    throw new Error(`Return null or an object with some of these fields: ${FIELDS}`);
  }
  const findings: ScriptFinding[] = [];
  for (const [field, content] of Object.entries(returned)) {
    if (!isField(field)) throw new Error(`“${field.slice(0, 40)}” is not a field. Use ${FIELDS}`);
    for (const each of Array.isArray(content) ? content : [content]) {
      if (each === null) continue;
      if (typeof each !== 'string') throw new Error(`${field} must be text or a list of texts`);
      const value = each.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
      if (value.length > MAX_LENGTH) throw new Error(`${field} is longer than ${MAX_LENGTH} characters`);
      if (!value || findings.some((finding) => finding.field === field && finding.value === value)) continue;
      if (findings.length === MAX_FINDINGS) throw new Error(`Return at most ${MAX_FINDINGS} values`);
      findings.push({ field, value, codes: codes.flatMap(({ text }, index) => (text.includes(value) ? [index] : [])) });
    }
  }
  return findings;
}
