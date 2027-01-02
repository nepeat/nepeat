/**
 * The contract between the protocol code, the simulator and the pages.
 * Pages use only `Scanner`; they never see a report.
 */

/** Interface 0 of a scanner in SNAPI mode: HID reports. `data` never contains the report ID. */
export interface HidLink {
  readonly name: string;
  readonly vendorId: number;
  readonly productId: number;
  readonly simulated: boolean;
  /** Bytes of an output report without its ID, or undefined when the descriptor does not list it. */
  outputSize(reportId: number): number | undefined;
  send(reportId: number, data: Uint8Array): Promise<void>;
  feature(reportId: number): Promise<Uint8Array>;
  onReport(listener: (reportId: number, data: Uint8Array) => void): () => void;
  onClose(listener: () => void): () => void;
  close(): Promise<void>;
}

/** Interface 1 of a scanner in SNAPI mode with imaging: bulk endpoints. */
export interface BulkLink {
  /** Waits for the next transfer. Rejects when the link is closed. */
  read(endpoint: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** Attribute types of remote management, by their letter on the wire. C, I and L are the signed B, W and D. */
export type AttributeType = 'F' | 'B' | 'C' | 'W' | 'I' | 'D' | 'L' | 'S' | 'A' | 'X';

export type AttributeValue = number | string | number[];

export interface Attribute {
  id: number;
  type: AttributeType;
  value: AttributeValue;
  /** For arrays: the letter of the elements. */
  element?: string;
}

export interface Scan {
  at: number;
  /** SNAPI code type number. */
  codeType: number;
  codeName: string;
  data: Uint8Array;
  text: string;
}

/**
 * How a sound is asked for: attribute 6000 with one byte, which Zebra's own software sends, or with two,
 * or the report for the beeper. A scanner can accept one of them and stay quiet.
 */
export type BeepWay = 'action' | 'wide' | 'report';

export type Mode = 'barcode' | 'image' | 'video';
export type Led = 'green' | 'red' | 'yellow';

export interface Picture {
  at: number;
  mode: 'image' | 'video';
  format: 'jpeg' | 'bmp' | 'tiff' | 'unknown';
  /** The 32 bytes ahead of the picture. */
  header: Uint8Array;
  data: Uint8Array;
}

export type Notice = 'decode' | 'power-up' | 'parameter-error' | 'parameter-stored' | 'defaults' | 'number-expected' | 'barcode-mode' | 'image-mode' | 'video-mode' | 'unknown';

export interface ScannerEvents {
  scan: Scan;
  picture: Picture;
  /** A picture is arriving: how much of it has come, in bytes or in parts of a scan. */
  receiving: { mode: 'image' | 'video'; got: number; of: number };
  notice: { notice: Notice; code: number };
  /** A fault that did not come from a call, such as a broken report. */
  fault: Error;
  close: undefined;
}

export interface Scanner {
  readonly name: string;
  readonly protocol: 'snapi' | 'ssi' | 'hid-pos';
  readonly simulated: boolean;
  readonly can: {
    /** Reading and writing settings and attributes. */
    manage: boolean;
    /** Aim, trigger, beeper. */
    control: boolean;
    /** The picture endpoints are open. It does not say that the model sends pictures. */
    pictures: boolean;
  };
  on<K extends keyof ScannerEvents>(event: K, listener: (value: ScannerEvents[K]) => void): () => void;

  listAttributes(): Promise<number[]>;
  /** Attributes that the scanner does not know are missing from the result. */
  getAttributes(ids: number[], progress?: (done: number, all: number) => void): Promise<Map<number, Attribute>>;
  /**
   * `store` keeps the value after a restart. Does not read back; see `changeSetting` in settings.ts.
   * `plain` picks the byte layout of types W, D and X; see `writeAttribute` in rsm.ts.
   */
  setAttribute(attribute: Attribute, store: boolean, plain?: boolean): Promise<void>;
  /** An attribute of type X, such as 6000 for the beeper and the lights. */
  action(id: number, value: number): Promise<void>;
  /** The ways that this scanner may take, and the one that `action` uses. Empty where there is no choice. */
  readonly beepWays: readonly BeepWay[];
  beepWay: BeepWay;
  beep(way: BeepWay, value: number): Promise<void>;

  aim(on: boolean): Promise<void>;
  /** Presses or releases the trigger. */
  trigger(on: boolean): Promise<void>;
  /** Lets the scanner read codes or stops it. */
  enable(on: boolean): Promise<void>;
  mode(mode: Mode): Promise<void>;
  attachPictures(link: BulkLink): void;
  close(): Promise<void>;
}

/** The scanner answered, but not with success. */
export class Refused extends Error {
  constructor(readonly command: number, readonly status: number) {
    const why = { 2: 'the command failed', 3: 'this model does not support it', 4: 'not possible in the present mode' }[status] ?? `status ${status}`;
    super(`The scanner refused: ${why}`);
    this.name = 'Refused';
  }
}

/** Nothing came back in time: out of reach, asleep, or not in the right USB mode. */
export class Silent extends Error {
  constructor(what: string) {
    super(`The scanner did not answer (${what})`);
    this.name = 'Silent';
  }
}
