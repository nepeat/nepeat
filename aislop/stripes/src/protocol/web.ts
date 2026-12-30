/** The browser's side of the links: WebHID for reports, WebUSB for pictures. */
import type { BulkLink, HidLink } from './types.js';
import { Out, SNAPI_PRODUCT, VENDOR } from './snapi.js';

export const supported = () => ({ hid: 'hid' in navigator, usb: 'usb' in navigator, serial: 'serial' in navigator });

const view = (data: DataView) => new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));

export async function openHid(device: HIDDevice): Promise<HidLink> {
  if (!device.opened) await device.open();
  const sizes = new Map<number, number>();
  const walk = (collections: readonly HIDCollectionInfo[]) => {
    for (const { outputReports, children } of collections) {
      for (const { reportId, items } of outputReports ?? []) {
        const bits = (items ?? []).reduce((sum, item) => sum + (item.reportSize ?? 0) * (item.reportCount ?? 0), 0);
        sizes.set(reportId ?? 0, Math.ceil(bits / 8));
      }
      walk(children ?? []);
    }
  };
  walk(device.collections);
  const closed = new Set<() => void>();
  let closing = false;
  let reopening: Promise<void> | undefined;
  const reopen = () => reopening ??= (async () => {
    await device.close().catch(() => {});
    await device.open();
  })().finally(() => { reopening = undefined; });
  const send = (id: number, data: Uint8Array) => device.sendReport(id, data as Uint8Array<ArrayBuffer>);
  return {
    name: device.productName || 'Scanner',
    vendorId: device.vendorId,
    productId: device.productId,
    simulated: false,
    outputSize: id => sizes.get(id),
    // After the computer slept, the handle can be dead without a disconnect event.
    async send(id, data) {
      try {
        await send(id, data);
      } catch (error) {
        if (closing) throw error;
        try {
          await reopen();
        } catch {
          for (const listener of closed) listener();
          throw new Error('The connection is closed');
        }
        await send(id, data);
      }
    },
    feature: async id => view(await device.receiveFeatureReport(id)),
    onReport(listener) {
      const heard = (event: HIDInputReportEvent) => listener(event.reportId, view(event.data));
      device.addEventListener('inputreport', heard);
      return () => device.removeEventListener('inputreport', heard);
    },
    onClose(listener) {
      const heard = (event: HIDConnectionEvent) => { if (event.device === device) listener(); };
      closed.add(listener);
      navigator.hid.addEventListener('disconnect', heard);
      return () => {
        closed.delete(listener);
        navigator.hid.removeEventListener('disconnect', heard);
      };
    },
    close() {
      closing = true;
      return device.close();
    },
  };
}

const takes = (collections: readonly HIDCollectionInfo[], reportId: number): boolean =>
  collections.some(({ outputReports, children }) => outputReports?.some(report => report.reportId === reportId) || takes(children ?? [], reportId));

/** A setting can give each model its own product ID, so the reports count too. */
export const speaksSnapi = (device: HIDDevice) => device.vendorId === VENDOR && (device.productId === SNAPI_PRODUCT || takes(device.collections, Out.manage));

/** All Zebra devices, so that a scanner in the wrong USB mode can be named instead of missing from the list. */
export async function askForHid(): Promise<HIDDevice | undefined> {
  const devices = await navigator.hid.requestDevice({ filters: [{ vendorId: VENDOR }] });
  return devices.find(speaksSnapi) ?? devices[0];
}

export async function knownHid(): Promise<HIDDevice | undefined> {
  return (await navigator.hid.getDevices()).find(speaksSnapi);
}

export async function openBulk(device: USBDevice): Promise<BulkLink> {
  await device.open();
  if (!device.configuration) await device.selectConfiguration(1);
  const inputs = (candidate: USBInterface) => candidate.alternates.flatMap(({ endpoints }) => endpoints).filter(({ type, direction }) => type === 'bulk' && direction === 'in');
  const found = device.configuration?.interfaces.find(candidate => inputs(candidate).length);
  if (!found) {
    await device.close();
    throw new Error('This USB mode has no picture interface');
  }
  await device.claimInterface(found.interfaceNumber);
  const has = new Set(inputs(found).map(({ endpointNumber }) => endpointNumber));
  let end!: (error: Error) => void;
  const ended = new Promise<never>((_, reject) => { end = reject; });
  ended.catch(() => {});
  return {
    async read(endpoint) {
      if (!has.has(endpoint)) return ended;
      const { data, status } = await device.transferIn(endpoint, 16384);
      if (status === 'stall') await device.clearHalt('in', endpoint);
      return data ? view(data) : new Uint8Array();
    },
    close() {
      end(new Error('The connection is closed'));
      return device.close();
    },
  };
}

export const askForUsb = () => navigator.usb.requestDevice({ filters: [{ vendorId: VENDOR }] });
