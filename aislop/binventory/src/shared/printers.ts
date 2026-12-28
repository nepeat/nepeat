export interface PrinterTarget {
  id: number;
  name: string;
  kind: 'signmaker' | 'zebra';
  connection: 'browser' | 'usb' | 'network';
  daemonId: number | null;
  address: string | null;
  port: number | null;
  serialNumber: string | null;
  dpi: 203 | 300;
  media: 'tape' | '2x1';
  problem: string | null;
  battery: number | null;
  online: boolean;
}

export interface PrintDaemon {
  id: number;
  name: string;
  online: boolean;
  revoked: boolean;
  method: 'paired' | 'key';
  lastSeenAt: number | null;
}

export interface PrinterInput {
  id?: number;
  name: string;
  kind: PrinterTarget['kind'];
  connection: 'usb' | 'network';
  daemonId: number;
  address: string | null;
  dpi: PrinterTarget['dpi'];
  serialNumber: string | null;
}

export const BROWSER_PRINTER = 1;
export const PRINTER_PORT = 9100;
export const ZEBRA_SERIAL = /^[A-Z0-9][A-Z0-9._-]{2,63}$/;
export const STICKER_CODE = /^prn-[1-9]\d{0,14}$/i;
export const printerCode = (printer: PrinterTarget) => printer.address ?? `prn-${printer.id}`;

export function printerAddress(text: string): string | null {
  const address = text.trim();
  const parts = address.split('.');
  return parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
    ? address : null;
}

export const MINI_LENGTH = 30;
export const LABEL_LENGTHS = [100, 75, MINI_LENGTH] as const;
/** A station can still receive an existing bitmap from the queue or an older client. */
export const TAPE_LENGTHS = [...LABEL_LENGTHS, 42] as const;
export const STATION_LENGTHS_HEADER = 'X-Binventory-Tape-Lengths';
export const DOTS_PER_MM = 8;
export const PICTURE_WIDTH = 400;
export const pictureBytes = (length: number) => (PICTURE_WIDTH / 8) * length * DOTS_PER_MM;
