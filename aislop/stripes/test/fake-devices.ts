/** Stands in for Chrome's device access in the browser test: the simulated scanner behind fake HID, USB and serial devices, which count what is asked and opened. */
import { packet, Op } from '../src/protocol/ssi.js';
import { simulatedLinks, simulator } from '../src/sim/index.js';
import type { BulkLink, HidLink } from '../src/protocol/types.js';

const VENDOR = 0x05e0;
const SNAPI = 0x1900;
/** Permissions outlive a reload, as in Chrome. */
const allowed = new Set<string>(JSON.parse(sessionStorage.getItem('fake') ?? '[]') as string[]);
const allow = (kind: string) => sessionStorage.setItem('fake', JSON.stringify([...allowed.add(kind)]));

const counts = { asked: { hid: 0, usb: 0, serial: 0 }, opened: { hid: 0, usb: 0, claim: 0, serial: 0 }, filters: [] as unknown[] };
const sim = simulator();

class Hid extends EventTarget {
  vendorId = VENDOR;
  productId = SNAPI;
  productName = 'Fake CR2278';
  opened = false;
  private link?: HidLink;
  collections = [{
    usagePage: 0xff45, usage: 0x4b00, type: 1, children: [], inputReports: [], featureReports: [],
    outputReports: Array.from({ length: 16 }, (_, id) => ({ id, size: simulatedLinks().hid.outputSize(id) }))
      .filter(({ size }) => size !== undefined).map(({ id, size }) => ({ reportId: id, items: [{ reportSize: 8, reportCount: size }] })),
  }];

  async open() {
    if (this.opened) throw new DOMException('The device is already open.', 'InvalidStateError');
    counts.opened.hid++;
    this.opened = true;
    this.link = simulatedLinks().hid;
    this.link.onReport((reportId, data) => this.dispatchEvent(Object.assign(new Event('inputreport'), { reportId, data: new DataView(data.slice().buffer) })));
  }
  async close() { this.opened = false; await this.link?.close(); }
  sendReport(id: number, data: Uint8Array) { return this.link!.send(id, data); }
  async receiveFeatureReport() { return new DataView(new ArrayBuffer(4)); }
}

class Usb {
  vendorId = VENDOR;
  productId = SNAPI;
  productName = 'Fake CR2278';
  serialNumber = 'FAKE-USB-1';
  opened = false;
  private link?: BulkLink;
  private readonly interfaces = [{ interfaceNumber: 1, alternates: [{ alternateSetting: 0, interfaceClass: 255, interfaceSubclass: 0, interfaceProtocol: 0,
    endpoints: [1, 2, 3, 4].map(endpointNumber => ({ endpointNumber, direction: 'in', type: 'bulk', packetSize: 512 })) }] }];
  configuration = { configurationValue: 1, interfaces: this.interfaces };
  configurations = [this.configuration];

  async open() { if (!this.opened) counts.opened.usb++; this.opened = true; }
  async close() { this.opened = false; await this.link?.close(); }
  async claimInterface() { counts.opened.claim++; this.link = simulatedLinks().bulk; }
  async transferIn(endpoint: number) {
    const data = await this.link!.read(endpoint);
    return { status: 'ok', data: new DataView(data.slice().buffer) };
  }
}

/** Knows management only as far as beginning it, and says yes to all else. */
class Port extends EventTarget {
  connected = true;
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  private out: ReadableStreamDefaultController<Uint8Array> | undefined;
  getInfo() { return { usbVendorId: VENDOR, usbProductId: 0x1701 }; }

  async open() {
    if (this.readable) throw new DOMException('The port is already open.', 'InvalidStateError');
    counts.opened.serial++;
    this.readable = new ReadableStream({
      start: controller => { this.out = controller; },
      cancel: () => { this.out = undefined; },
    });
    const out = this.out;
    this.writable = new WritableStream({ write: bytes => {
      if (bytes.length === 1) return;
      const command = bytes[6]!;
      const answer = bytes[1] !== Op.manage ? packet(Op.ack, [], 0, 0)
        : packet(Op.manage, command === 0x20 ? [0, 8, 0x20, 0, 0, 0xf0, 0, 0xf0] : [0, 6, command, 0, 0xff, 0xff], 0, 0);
      setTimeout(() => { if (out === this.out) out?.enqueue(answer); }, 1);
    } });
  }
  async close() {
    this.out = undefined;
    this.readable = this.writable = null;
  }
  drop() {
    this.connected = false;
    this.readable = null;
    this.out?.error(new DOMException('The device has been lost.', 'NetworkError'));
    this.out = undefined;
  }
}

let mode: 'snapi' | 'serial' = 'snapi';
let plugged = true;
let hid = new Hid();
let usb = new Usb();
let port = new Port();

const on = (kind: 'snapi' | 'serial', permission: string) => plugged && mode === kind && allowed.has(permission);
const buses = {
  hid: Object.assign(new EventTarget(), {
    getDevices: async () => on('snapi', 'hid') ? [hid] : [],
    requestDevice: async () => { counts.asked.hid++; allow('hid'); return [hid]; },
  }),
  usb: Object.assign(new EventTarget(), {
    getDevices: async () => on('snapi', 'usb') ? [usb] : [],
    requestDevice: async ({ filters }: { filters: unknown[] }) => { counts.asked.usb++; counts.filters.push(...filters); allow('usb'); return usb; },
  }),
  serial: Object.assign(new EventTarget(), {
    getPorts: async () => on('serial', 'serial') ? [port] : [],
    requestPort: async () => { counts.asked.serial++; allow('serial'); return port; },
  }),
};
for (const [name, value] of Object.entries(buses)) Object.defineProperty(navigator, name, { value });

const tell = (bus: EventTarget, type: string, device: unknown) => bus.dispatchEvent(Object.assign(new Event(type), { device }));

const fake = {
  counts,
  documents: () => { sim.personality = 'documents'; },
  serialMode: () => { mode = 'serial'; },
  unplug() {
    plugged = false;
    sim.unplug();
    port.drop();
    tell(buses.usb, 'disconnect', usb);
    tell(buses.hid, 'disconnect', hid);
  },
  /** The two sides of the device can come in either order. */
  plug(usbFirst: boolean) {
    plugged = true;
    [hid, usb, port] = [new Hid(), new Usb(), new Port()];
    if (mode === 'serial') {
      // Chrome's event comes from the port and bubbles up to navigator.serial.
      const event = new Event('connect');
      Object.defineProperty(event, 'target', { value: port });
      return void buses.serial.dispatchEvent(event);
    }
    const sides = [() => allowed.has('hid') && tell(buses.hid, 'connect', hid), () => allowed.has('usb') && tell(buses.usb, 'connect', usb)];
    for (const side of usbFirst ? sides.reverse() : sides) side();
  },
};
declare global {
  interface Window { fake: typeof fake }
}
window.fake = fake;
