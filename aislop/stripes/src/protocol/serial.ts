/** The browser's side of the serial link: Web Serial, for CDC, RS-232 and Bluetooth serial ports. */
import { VENDOR } from './snapi.js';

export interface SerialLink {
  readonly name: string;
  readonly simulated: boolean;
  write(bytes: Uint8Array): Promise<void>;
  onData(listener: (bytes: Uint8Array) => void): () => void;
  onClose(listener: () => void): () => void;
  close(): Promise<void>;
}

export const SPP_SERVICE = '00001101-0000-1000-8000-00805f9b34fb';
/** Zebra's own service class for SSI over Bluetooth Classic. */
export const SSI_SERVICE = 'a1220169-e854-473e-9cb5-873acbdf1f13';

/** Without a filter, so that every port is offered. Bluetooth services other than SPP have to be named. */
export async function askForSerial(): Promise<SerialPort | undefined> {
  try {
    return await navigator.serial.requestPort({ allowedBluetoothServiceClassIds: [SPP_SERVICE, SSI_SERVICE] } as SerialPortRequestOptions);
  } catch (error) {
    if ((error as Error).name === 'NotFoundError') return undefined;
    throw error;
  }
}

function portName(port: SerialPort): string {
  const info = port.getInfo() as SerialPortInfo & { bluetoothServiceClassId?: number | string };
  if (info.bluetoothServiceClassId !== undefined) return 'Bluetooth scanner';
  return info.usbVendorId === VENDOR ? 'Zebra scanner' : 'Serial scanner';
}

export async function openSerial(port: SerialPort): Promise<SerialLink> {
  await port.open({ baudRate: 9600 });
  const writer = port.writable!.getWriter();
  const data = new Set<(bytes: Uint8Array) => void>();
  const closed = new Set<() => void>();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let closing = false;

  const reading = (async () => {
    let done = false;
    // A framing or parity error ends one stream; the port then offers a new one.
    while (!done && !closing && port.readable) {
      reader = port.readable.getReader();
      try {
        while (!done) {
          const read = await reader.read();
          done = read.done;
          if (read.value) for (const listener of data) listener(read.value);
        }
      } catch {
        // The loop condition tells whether the port is still there.
      } finally {
        reader.releaseLock();
      }
    }
  })();

  // The port went away by itself: give it back, so that it can be opened again.
  void reading.then(async () => {
    if (closing) return;
    closing = true;
    writer.releaseLock();
    await port.close().catch(() => {});
    for (const listener of closed) listener();
  });

  return {
    name: portName(port),
    simulated: false,
    write: bytes => writer.write(bytes),
    onData(listener) {
      data.add(listener);
      return () => void data.delete(listener);
    },
    onClose(listener) {
      closed.add(listener);
      return () => void closed.delete(listener);
    },
    async close() {
      if (closing) return;
      closing = true;
      await reader?.cancel().catch(() => {});
      await reading;
      await writer.abort().catch(() => {});
      writer.releaseLock();
      await port.close();
    },
  };
}
