/** What the simulated printer offers to a test, as `window.printer`. */
export interface SimulatedPrinter {
  /** The fault bits of the status byte. */
  fault: number;
  /** How long one label takes, or longer if nobody has asked for the status in that time. */
  printsFor: number;
  /** Which label stays in the printer until a fault, counted from 1. */
  holdsLabel: number;
  /** That label is there, and the app has seen that it prints. */
  isHolding: boolean;
  /** Pauses of this many milliseconds end at once in the page, so that a test can print many labels. */
  skipsPausesOf: number;
  isPluggedIn: boolean;
  /** Does what the real one may do while its own menu is running. */
  ignoresJobs: boolean;
  shortWrite: boolean;
  failNextRead: boolean;
  isSilent: boolean;
  /** How many dots it feeds at most to look for a gap. */
  feedLimit: number;
  takesFeedLimit: boolean;
  tellsSettings: boolean;
  /** Everything it was sent. */
  sent: string[];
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
    holdsLabel: 0,
    isHolding: false,
    skipsPausesOf: 0,
    isPluggedIn: true,
    ignoresJobs: false,
    shortWrite: false,
    failNextRead: false,
    isSilent: false,
    feedLimit: 2030,
    takesFeedLimit: true,
    tellsSettings: true,
    sent: [],
    ...start,
  };
  const wait = setTimeout;
  const hurry = (run: () => void, milliseconds?: number) => wait(run, milliseconds === printer.skipsPausesOf ? 0 : milliseconds);
  Object.assign(globalThis, { printer, setTimeout: hurry });

  const CHOSEN = 'simulated-printer-chosen';
  const PRINT = '\r\nPRINT 1,1\r\n';
  const PAUSED = 0x10;
  const settings = (): Record<string, string> => ({
    MODEL: 'TX200',
    'SENSOR TYPE': 'GAP',
    'LIMIT FEED': String(printer.feedLimit),
  });
  let received = '';
  let isPrinting = false;
  let isSeenPrinting = false;
  let started = 0;
  const answers: number[] = [];
  let onAnswer: (() => void) | undefined;
  const lost = () => new DOMException('The device was disconnected.', 'NetworkError');

  const say = (text: string) => {
    if (!printer.isSilent) answers.push(...Array.from(text, (character) => character.charCodeAt(0)));
    onAnswer?.();
  };

  const work = () => {
    if (isPrinting || printer.fault) return;
    const LINE = /^(?:OUT "(.*?)";(.*)|LIMITFEED (\d+) dot)\r\n/;
    for (let line; (line = LINE.exec(received)); received = received.slice(line[0].length)) {
      const [, prompt, value, limit] = line;
      if (limit && printer.takesFeedLimit) printer.feedLimit = Number(limit);
      if (limit || !printer.tellsSettings) continue;
      const key = /^GETSETTING\$\(".*",".*","(.*)"\)$/.exec(value!)?.[1];
      say(`${prompt}${key === undefined ? value!.slice(1, -1) : (settings()[key] ?? '')}\r\n`);
    }
    const end = received.indexOf(PRINT);
    if (end < 0) return;
    const label = received.slice(0, end + PRINT.length);
    received = received.slice(label.length);
    if (printer.ignoresJobs) return;
    isPrinting = true;
    isSeenPrinting = false;
    const isHeld = ++started === printer.holdsLabel;
    const startedAt = Date.now();
    const move = () => {
      printer.isHolding = isHeld && isSeenPrinting && !printer.fault;
      if (printer.fault) return void (isPrinting = false);
      if (!isSeenPrinting || isHeld || Date.now() - startedAt < printer.printsFor) return void setTimeout(move, 20);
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
      if (printer.shortWrite && text.endsWith(PRINT)) return { status: 'ok', bytesWritten: data.length - 1 };
      printer.sent.push(text);
      if (text === '\x1b!?') {
        isSeenPrinting = isPrinting;
        say(String.fromCharCode(printer.fault | (isPrinting ? 0x20 : 0)));
      } else if (text === '\x1b!S') {
        say(`\x02${printer.fault === PAUSED ? '`' : '@'}@@@\x03\r\n`);
      } else if (text === '\x1b!O') {
        printer.fault &= ~PAUSED;
      } else if (text === '\x1b!.') {
        received = '';
      } else {
        received += text;
        setTimeout(work, 100);
      }
      return { status: 'ok', bytesWritten: data.length };
    },
    async transferIn() {
      if (printer.failNextRead) {
        printer.failNextRead = false;
        throw lost();
      }
      while (answers.length === 0) {
        await new Promise<void>((resolve) => (onAnswer = resolve));
        if (!device.opened || !printer.isPluggedIn) throw lost();
      }
      const data = new DataView(new Uint8Array(answers.splice(0, 64)).buffer);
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
