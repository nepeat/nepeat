import commands from './commands.json';
import settings from './settings.json';

export type Risk = 'none' | 'host' | 'link' | 'lockout';

/** A command key, or a setting and its value. */
export type Step = [string] | [number, number];
/** The setting barcodes that undo it, in scanning order and readable in that state; or what else does. */
export type Back = Step[] | 'computer' | 'pair' | 'trigger';

export interface Setting {
  /** Attribute number, the guide's "Parameter #". */
  id: number;
  /** The same number as SSI writes it. */
  ssi: string | null;
  name: string;
  group: string;
  /** Code family, for symbologies. */
  family?: string;
  type: 'flag' | 'byte' | 'word' | 'string' | 'array' | 'unknown';
  /** Of the DS2278, or of the only model in `models`. */
  default: number | string | null;
  /** Where another model starts with a different value. */
  defaults?: Record<string, number | string | null>;
  options?: { value: number; label: string; /** Text of the setting barcode, without FNC3. */ code?: string }[];
  range?: { min: number; max: number; step?: number; unit?: string };
  /** The value is typed with digit barcodes, after the barcode `code`. */
  entry?: 'digits';
  digits?: number;
  code?: string;
  models: string[];
  help?: string;
  risk: Risk;
  /** What goes wrong. Only with a risk. */
  why?: string;
  back?: Back;
  /** Values that carry no risk. */
  safe?: number[];
  /** A value with a risk also stops the reading of setting barcodes. */
  mutes?: boolean;
  /** Where the guide has it. */
  page?: string;
}

/** A setting barcode that is not one value of one setting. */
export interface Command {
  key: string;
  name: string;
  code: string;
  group: string;
  family?: string;
  /** Settings that the digits typed after this barcode go to. */
  sets?: number[];
  digits?: number;
  models: string[];
  help?: string;
  risk: Risk;
  why?: string;
  back?: Back;
  mutes?: boolean;
  page?: string;
}

export const SETTINGS = settings as Setting[];
export const COMMANDS = commands as Command[];

/** A cradle answers for itself. The scanner behind it stays silent on settings and attributes. */
export const isCradle = (model: unknown) => typeof model === 'string' && model.startsWith('CR');

/** `model` is attribute 533, such as DS2208-SR00007ZZWW. The defaults of a cradle are not known. */
export const defaultOf = (setting: Setting, model = '') => isCradle(model) ? null : setting.defaults?.[model.slice(0, 6)] ?? setting.default;

export const riskOf = ({ risk, safe }: Setting, value: unknown): Risk => safe?.includes(value as number) ? 'none' : risk;

/** Whether a number is a value that the setting takes. */
export function allowed(value: number, { type, range, options }: Setting): boolean {
  if (options?.some(option => option.value === value)) return true;
  if (range) return Number.isInteger(value) && value >= range.min && value <= range.max && (value - range.min) % (range.step ?? 1) === 0;
  return !options?.length && (type !== 'flag' || value === 0 || value === 1);
}

const byId = new Map(SETTINGS.map(setting => [setting.id, setting]));
export const settingById = (id: number) => byId.get(id);
export const command = (key: string) => COMMANDS.find(one => one.key === key);
