import commands from './commands.json';
import settings from './settings.json';

export type Risk = 'none' | 'host' | 'link' | 'lockout';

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
  default: number | string | null;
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
  page?: string;
}

export const SETTINGS = settings as Setting[];
export const COMMANDS = commands as Command[];

const byId = new Map(SETTINGS.map(setting => [setting.id, setting]));
export const settingById = (id: number) => byId.get(id);
export const command = (key: string) => COMMANDS.find(one => one.key === key);
