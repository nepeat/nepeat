/** What the browser tells about the devices, and what that means. */
export interface Report { id: number; bytes: number }
export interface Collection {
  usagePage: number;
  usage: number;
  input: Report[];
  output: Report[];
  feature: Report[];
  children: Collection[];
}

const reports = (list: readonly HIDReportInfo[] = []): Report[] => list.map(({ reportId = 0, items = [] }) => ({
  id: reportId,
  bytes: Math.ceil(items.reduce((sum, item) => sum + (item.reportSize ?? 0) * (item.reportCount ?? 0), 0) / 8),
}));

export const collections = (list: readonly HIDCollectionInfo[]): Collection[] => list.map(one => ({
  usagePage: one.usagePage ?? 0,
  usage: one.usage ?? 0,
  input: reports(one.inputReports),
  output: reports(one.outputReports),
  feature: reports(one.featureReports),
  children: collections(one.children ?? []),
}));

/** A device that was chosen, whatever its USB mode. */
export interface Picked { name: string; productId: number; mode: string; snapi: boolean; collections: Collection[] }

const every = (list: Collection[]): Collection[] => list.flatMap(one => [one, ...every(one.children)]);

/** By its reports, not its product ID: the ID can differ in SNAPI mode too. */
export function isSnapi(list: Collection[]): boolean {
  const out = new Set(every(list).flatMap(({ output }) => output.map(({ id }) => id)));
  return out.has(0x0d) && out.has(0x01);
}

const MODES: Record<number, string> = { 0x1200: 'Bar code scanner, keyboard-like', 0x1300: 'Bar code scanner (HID)', 0x1701: 'CDC serial', 0x1900: 'SNAPI' };

export const hex4 = (value: number) => value.toString(16).padStart(4, '0');
export const modeName = (productId: number) => MODES[productId] ?? `Unknown mode (${hex4(productId)})`;

export function picked(device: HIDDevice): Picked {
  const tree = collections(device.collections);
  return { name: device.productName, productId: device.productId, mode: modeName(device.productId), snapi: isSnapi(tree), collections: tree };
}

export function usbLayout(device: USBDevice) {
  return {
    vendorId: hex4(device.vendorId),
    productId: hex4(device.productId),
    product: device.productName ?? '',
    serialNumber: device.serialNumber ?? '',
    configurations: device.configurations.map(({ configurationValue, interfaces }) => ({
      configuration: configurationValue,
      interfaces: interfaces.map(({ interfaceNumber, alternates }) => ({
        interface: interfaceNumber,
        alternates: alternates.map(({ alternateSetting, interfaceClass, interfaceSubclass, interfaceProtocol, endpoints }) => ({
          alternate: alternateSetting,
          class: [interfaceClass, interfaceSubclass, interfaceProtocol],
          endpoints: endpoints.map(({ endpointNumber, direction, type, packetSize }) => ({ endpoint: endpointNumber, direction, type, packetSize })),
        })),
      })),
    })),
  };
}

export const UDEV = 'SUBSYSTEM=="hidraw", ATTRS{idVendor}=="05e0", TAG+="uaccess"\nSUBSYSTEM=="usb", ATTR{idVendor}=="05e0", TAG+="uaccess"';

/** What can keep the device shut on this system. */
export function openHint(agent: string): { text: string; code?: string } | undefined {
  if (/Android/.test(agent)) return undefined;
  if (/Linux/.test(agent)) return { text: 'Needs a udev rule, then replug:', code: UDEV };
  if (/Windows/.test(agent)) return { text: 'Close 123Scan and stop the Zebra CoreScanner service; either can hold the device. Pictures also need a WinUSB driver.' };
  return undefined;
}
