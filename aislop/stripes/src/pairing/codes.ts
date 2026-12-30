/** Host modes and cradle codes of the DS2278. Barcode texts come from the catalogue. */
import { command, settingById } from '../data/catalogue.js';

export const HOST_TYPE = 383;
export const ADDRESS = 541;
export const PAIRING_MODE = 542;
export const ON_CONTACTS = 545;
export const SECURITY = 1393;

/** The text of the barcode that sets one value of one setting. */
export function valueCode(id: number, value: number): string {
  const code = settingById(id)?.options?.find(option => option.value === value)?.code;
  if (!code) throw new Error(`No barcode for setting ${id} = ${value}`);
  return code;
}

export function commandCode(key: string): string {
  const code = command(key)?.code;
  if (!code) throw new Error(`No barcode for ${key}`);
  return code;
}

export const CRADLE_CLASSIC = 12;
export const CRADLE_LE = 21;

export interface Mode {
  /** Value of attribute 383. */
  host: number;
  name: string;
  use: string;
  /** The computer finds the scanner in its Bluetooth list. */
  found: boolean;
  /** The scanner can call, after a pairing barcode. */
  calls: boolean;
  /** Settings can be read and changed over this link. */
  manage: boolean;
}

export const MODES: Mode[] = [
  { host: 17, name: 'Keyboard', use: 'Types into any app', found: true, calls: true, manage: false },
  { host: 20, name: 'Keyboard, low energy', use: 'Types into any app; iPhone, iPad', found: true, calls: false, manage: false },
  { host: 15, name: 'Serial port, discoverable', use: 'Programs that read a serial port', found: true, calls: false, manage: false },
  { host: 14, name: 'Serial port, scanner calls', use: 'A computer waiting on an incoming serial port', found: false, calls: true, manage: false },
  { host: 13, name: 'SSI, discoverable', use: 'Zebra Scanner SDK apps on Android', found: true, calls: false, manage: true },
  { host: 22, name: 'SSI, scanner calls', use: 'Zebra mobile computers', found: false, calls: true, manage: true },
  { host: 23, name: 'SSI, low energy', use: 'Zebra Scanner SDK apps on iOS and Android', found: true, calls: true, manage: true },
];

export const connects = ({ found, calls }: Mode) => found && calls ? 'Either side' : found ? 'Computer or phone' : 'Scanner';
