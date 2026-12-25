/** What the simulated printer offers to a test, as `window.printer`. */
export interface SimulatedPrinter {
  /** The fault bits of the status byte. */
  fault: number;
  /** How long one label takes. */
  printsFor: number;
  isPluggedIn: boolean;
  /** Does what the real one may do while its own menu is running. */
  ignoresJobs: boolean;
  isSilent: boolean;
}

/**
 * Replaces WebUSB in a page with a printer that understands the TSPL2 commands the app uses. Runs inside the page, so
 * it cannot use anything from outside. Every finished label goes to `window.labelPrinted` as base64.
 */
export function simulatePrinter(start: Partial<SimulatedPrinter>) {
  const report = (globalThis as unknown as { labelPrinted: (label: string) => void }).labelPrinted;
  const printer: SimulatedPrinter = {
    fault: 0,
    printsFor: 600,
    isPluggedIn: true,
    ignoresJobs: false,
    isSilent: false,
    ...start,
  };
  Object.assign(globalThis, { printer });

  const CHOSEN = 'simulated-printer-chosen';
  const PRINT = '\r\nPRINT 1,1\r\n';
  let received = '';
  let isPrinting = false;
  let answers: number[] = [];
  let onAnswer: (() => void) | undefined;
  const lost = () => new DOMException('The device was disconnected.', 'NetworkError');

  const work = () => {
    if (isPrinting || printer.fault) return;
    const end = received.indexOf(PRINT);
    if (end < 0) return;
    const label = received.slice(0, end + PRINT.length);
    received = received.slice(label.length);
    if (printer.ignoresJobs) return;
    isPrinting = true;
    const startedAt = Date.now();
    const move = () => {
      if (printer.fault) return void (isPrinting = false);
      if (Date.now() - startedAt < printer.printsFor) return void setTimeout(move, 20);
      isPrinting = false;
      report(btoa(label));
      work();
    };
    move();
  };

  const device = {
    vendorId: 0x1203,
    productId: 0x0001,
    productName: 'Simulated printer',
    opened: false,
    configuration: { configurationValue: 1 },
    configurations: [
      {
        configurationValue: 1,
        interfaces: [
          {
            interfaceNumber: 0,
            alternates: [
              {
                alternateSetting: 0,
                interfaceClass: 7,
                interfaceProtocol: 2,
                endpoints: [
                  { type: 'bulk', direction: 'out', endpointNumber: 1 },
                  { type: 'bulk', direction: 'in', endpointNumber: 2 },
                ],
              },
            ],
          },
        ],
      },
    ],
    async open() {
      if (!printer.isPluggedIn) throw lost();
      device.opened = true;
    },
    async close() {
      device.opened = false;
      onAnswer?.();
    },
    async claimInterface() {},
    async forget() {
      localStorage.removeItem(CHOSEN);
    },
    async transferOut(_: number, data: Uint8Array) {
      if (!printer.isPluggedIn || !device.opened) throw lost();
      const text = Array.from(data, (byte) => String.fromCharCode(byte)).join('');
      if (text === '\x1b!?') {
        if (!printer.isSilent) answers.push(printer.fault | (isPrinting ? 0x20 : 0));
        onAnswer?.();
      } else if (text === '\x1b!.') {
        received = '';
      } else {
        received += text;
        setTimeout(work, 100);
      }
      return { status: 'ok', bytesWritten: data.length };
    },
    async transferIn() {
      while (answers.length === 0) {
        await new Promise<void>((resolve) => (onAnswer = resolve));
        if (!device.opened || !printer.isPluggedIn) throw lost();
      }
      const data = new DataView(new Uint8Array(answers).buffer);
      answers = [];
      return { status: 'ok', data };
    },
  };

  const usb = Object.assign(new EventTarget(), {
    getDevices: async () => (printer.isPluggedIn && localStorage.getItem(CHOSEN) ? [device] : []),
    requestDevice: async () => {
      localStorage.setItem(CHOSEN, 'yes');
      return device;
    },
  });
  Object.defineProperty(navigator, 'usb', { value: usb, configurable: true });
}
