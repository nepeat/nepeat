import type { ZebraProblem } from '../shared/zebra.js';
import type { PrinterLink } from './link.js';
import { MENU_FILES, type MenuFile } from './zebra-menu.js';

export class ZebraError extends Error {
  constructor(readonly problem: ZebraProblem) {
    super(problem);
  }
}

export const settings = {
  'device.friendly_name': 'name',
  'ezpl.media_type': 'media',
  'ezpl.print_width': 'media',
  'zpl.label_length': 'media',
  'display.root_wml': 'menu',
  'wlan.enable': 'radio',
  'wlan.country_code': 'radio',
  'wlan.band_preference': 'radio',
  'wlan.operating_mode': 'radio',
  'wlan.ip.protocol': 'ip',
  'wlan.ip.addr': 'ip',
  'wlan.ip.netmask': 'ip',
  'wlan.ip.gateway': 'ip',
  'wlan.ip.dhcp.option12': 'ip',
  'wlan.ip.dhcp.option12_format': 'ip',
  'wlan.essid': 'wifi',
  'wlan.security': 'wifi',
} as const;

type Setting = keyof typeof settings;
export type Values = Partial<Record<Setting, string>>;
const facts = [
  'device.unique_id', 'device.product_name', 'appl.name', 'appl.link_os_version', 'head.resolution.in_dpi',
  'interface.network.active.ip_addr', 'ip.active_network', 'device.feature.802_11ax',
  'power.relative_state_of_charge', 'wlan.signal_strength', 'zpl.system_error', 'wlan.wpa.wpa_version',
] as const;
export type Reading = Record<Setting | typeof facts[number], string>;

export function entries(values: Values) {
  return Object.entries(values) as [Setting, string][];
}

export function safeValue(value: unknown): value is string {
  return typeof value === 'string' && /^[\x20-\x7e]{0,128}$/.test(value) && !/["\\]/.test(value);
}

const get = (key: string) => `! U1 getvar "${key}"\r\n`;

const SILENT_FOR = 3000;
const LONGEST_ANSWER = 9000;

export class LinkOS {
  constructor(private readonly link: PrinterLink) {}

  private async exchange(command: string, complete: (bytes: Buffer) => boolean, limit = 16_384) {
    await this.link.write(Buffer.from(command));
    const end = Date.now() + LONGEST_ANSWER;
    let bytes: Buffer = Buffer.alloc(0);
    // A slow printer may need long for all of it, but not for the next part.
    for (let left = LONGEST_ANSWER; left > 0; left = end - Date.now()) {
      const chunk = await this.link.read(Math.min(SILENT_FOR, left));
      if (!chunk.length || bytes.length + chunk.length > limit) break;
      bytes = Buffer.concat([bytes, chunk]);
      if (complete(bytes)) return bytes;
    }
    throw new ZebraError('offline');
  }

  async read(): Promise<Reading> {
    const keys = [...facts, ...Object.keys(settings)];
    const bytes = await this.exchange(keys.map(get).join(''), (data) =>
      data.toString('latin1').split('"').length >= keys.length * 2 + 1);
    const parts = bytes.toString('latin1').split('"');
    if (parts.length !== keys.length * 2 + 1 || parts.some((part, i) => i % 2 === 0 && part.trim())) {
      throw new ZebraError('verify');
    }
    return Object.fromEntries(keys.map((name, i) => [name, parts[2 * i + 1]!])) as Reading;
  }

  async set(key: Setting | 'wlan.wpa.psk' | 'wlan.password', value: string) {
    if ((!Object.hasOwn(settings, key) && key !== 'wlan.wpa.psk' && key !== 'wlan.password') || !safeValue(value)) {
      throw new ZebraError('verify');
    }
    await this.link.write(Buffer.from(`! U1 setvar "${key}" "${value}"\r\n`));
  }

  private async fileResponse(command: string, serial: string) {
    const end = Buffer.from(`"${serial}"`);
    const bytes = await this.exchange(`${command}\r\n${get('device.unique_id')}`, (data) => {
      const index = data.lastIndexOf(end);
      return index >= 0 && !data.subarray(index + end.length).toString('latin1').trim();
    }, 65_536);
    return bytes.subarray(0, bytes.lastIndexOf(end));
  }

  async directory(serial: string) {
    const text = (await this.fileResponse('! U1 do "file.dir" "E:"', serial)).toString('latin1').toUpperCase();
    if (!/\bDIR\s+E:|BYTES FREE|E:[\w.-]+\.\w+/.test(text)) throw new ZebraError('files');
    return MENU_FILES.filter((file) => text.includes(file));
  }

  async matches(serial: string, file: MenuFile, expected: Buffer) {
    const response = await this.fileResponse(`! U1 do "file.type" "E:${file}"`, serial);
    const start = response.indexOf(expected);
    return start >= 0 && /^[\r\n"]*$/.test(response.subarray(0, start).toString('latin1')) &&
      /^[\r\n"]*$/.test(response.subarray(start + expected.length).toString('latin1'));
  }

  async upload(serial: string, file: MenuFile, data: Buffer) {
    const size = data.length.toString(16).toUpperCase().padStart(8, '0');
    const header = Buffer.from(`! CISDFCRC16\r\n0000\r\n${file}\r\n${size}\r\n0000\r\n`);
    await this.link.write(Buffer.concat([header, data]));
    if (!await this.matches(serial, file, data)) throw new ZebraError('verify');
  }

  async remove(file: MenuFile) {
    await this.link.write(Buffer.from(`! U1 do "file.delete" "E:${file}"\r\n`));
  }
}
