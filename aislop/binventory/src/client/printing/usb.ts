import type { PrinterLink } from './link.js';

const PRINTER_CLASS = 7;
const TWO_WAY = 2;
const ANSWER_WITHIN = 2_000;
const SEND_WITHIN = 30_000;

const USED_ELSEWHERE =
  'Another program on this computer is using the printer. Remove it from the printer list in the system settings, then unplug the USB cable and plug it in again';

interface Place {
  configuration: number;
  interface: number;
  alternate: number;
  output: number;
  input: number;
}

function findPrinter(device: USBDevice): Place | null {
  const places = device.configurations.flatMap(({ configurationValue, interfaces }) =>
    interfaces.flatMap(({ interfaceNumber, alternates }) =>
      alternates.flatMap(({ alternateSetting, interfaceClass, interfaceProtocol, endpoints }) => {
        const bulk = (direction: USBDirection) =>
          endpoints.find((endpoint) => endpoint.type === 'bulk' && endpoint.direction === direction)?.endpointNumber;
        const [output, input] = [bulk('out'), bulk('in')];
        if (interfaceClass !== PRINTER_CLASS || output === undefined || input === undefined) return [];
        const place = { configuration: configurationValue, interface: interfaceNumber, alternate: alternateSetting };
        return [{ ...place, output, input, isTwoWay: interfaceProtocol === TWO_WAY }];
      }),
    ),
  );
  return places.find(({ isTwoWay }) => isTwoWay) ?? places[0] ?? null;
}

const pause = (milliseconds: number) => new Promise<null>((resolve) => setTimeout(() => resolve(null), milliseconds));

async function open(device: USBDevice, place: Place): Promise<PrinterLink> {
  await device.open().catch((error: Error) => {
    throw new Error(`Chrome could not open the printer (${error.message})`);
  });
  try {
    if (device.configuration?.configurationValue !== place.configuration) {
      await device.selectConfiguration(place.configuration);
    }
    await device.claimInterface(place.interface);
    if (place.alternate !== 0) await device.selectAlternateInterface(place.interface, place.alternate);
  } catch {
    await device.close().catch(() => undefined);
    throw new Error(USED_ELSEWHERE);
  }

  let onAnswer: ((bytes: Uint8Array) => void) | undefined;
  // Chrome cannot cancel a read, so one is always open and an answer nobody waits for is dropped.
  const listen = async () => {
    while (device.opened) {
      const { data, status } = await device.transferIn(place.input, 64);
      if (status === 'stall') await device.clearHalt('in', place.input);
      else if (data && data.byteLength > 0) onAnswer?.(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      else await pause(50);
    }
  };
  let listening = true;
  listen().catch(() => {
    listening = false;
  });

  const send = async (data: Uint8Array) => {
    if (!listening) throw new Error('The printer stopped reporting its status');
    const sent = await Promise.race([device.transferOut(place.output, new Uint8Array(data)), pause(SEND_WITHIN)]);
    if (sent?.status !== 'ok' || sent.bytesWritten !== data.byteLength) throw new Error('The printer did not accept the data');
  };
  return {
    name: device.productName?.trim() || 'USB printer',
    send,
    ask: async (question, isWhole = () => true) => {
      let answer = new Uint8Array();
      let hear = () => {};
      onAnswer = (bytes) => {
        answer = new Uint8Array([...answer, ...bytes]);
        hear();
      };
      await send(new TextEncoder().encode(question));
      while (answer.length === 0 || !isWhole(answer)) {
        const more = new Promise<true>((resolve) => (hear = () => resolve(true)));
        if (!(await Promise.race([more, pause(ANSWER_WITHIN)]))) break;
      }
      onAnswer = undefined;
      return answer.length > 0 ? answer : null;
    },
    close: () => device.close(),
  };
}

/** Opens the printer that was chosen earlier. Null when it is not plugged in or none was chosen. */
export async function openUsbPrinter(): Promise<PrinterLink | null> {
  for (const device of await navigator.usb.getDevices()) {
    const place = findPrinter(device);
    if (place) return open(device, place);
  }
  return null;
}

/** Shows Chrome's list of USB printers. Works only right after a click. False when nothing was chosen. */
export async function chooseUsbPrinter(): Promise<boolean> {
  const chosen = await navigator.usb
    .requestDevice({ filters: [{ classCode: PRINTER_CLASS }] })
    .catch((error: DOMException) => {
      if (error.name === 'NotFoundError') return null;
      throw error;
    });
  if (!chosen) return false;
  if (!findPrinter(chosen)) {
    await chosen.forget();
    throw new Error('That printer cannot report its status over USB');
  }
  for (const device of await navigator.usb.getDevices()) if (device !== chosen) await device.forget();
  return true;
}
