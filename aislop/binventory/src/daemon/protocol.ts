import { setTimeout as pause } from 'node:timers/promises';
import { LABEL_LENGTHS, ZEBRA_SERIAL, type PrinterTarget } from '../shared/printers.js';
import { findProblem, printTape, type Result } from '../shared/print-tape.js';
import { labelCommands } from '../shared/tspl.js';
import { zebraCommands } from '../shared/zpl.js';
import type { PrinterLink } from './link.js';

const bytes = (text: string) => Buffer.from(text, 'ascii');
const tape = (link: PrinterLink) => ({
  send: (data: Uint8Array) => link.write(data),
  async ask(question: string) {
    await link.write(bytes(question));
    return link.read(1800);
  },
});

async function ask(link: PrinterLink, question: string, complete: (answer: string) => boolean) {
  await link.write(bytes(question));
  const until = Date.now() + 1800;
  let answer = '';
  while (Date.now() < until) {
    const chunk = await link.read(Math.max(1, until - Date.now()));
    if (!chunk.length || answer.length + chunk.length > 2048) break;
    answer += Buffer.from(chunk).toString('latin1');
    if (complete(answer)) return answer.trim();
  }
  return '';
}

type Setting = 'device.unique_id' | 'head.resolution.in_dpi' | 'power.relative_state_of_charge' | 'power.percent_full' | 'odometer.total_label_count';
async function setting(link: PrinterLink, name: Setting) {
  const answer = await ask(link, `! U1 getvar "${name}"\r\n`, (s) => /^\s*"[^"]*"\s*$/.test(s));
  return answer.slice(1, -1);
}

export function readZebraStatus(answer: string) {
  const lines = Array.from(answer.matchAll(/\x02([^\x02\x03]+)\x03/g), ([, text]) => text!.split(','));
  const [first, second] = lines;
  if (lines.length !== 3 || first?.length !== 12 || second?.length !== 11 ||
      !first.every((field) => /^\d+$/.test(field)) || !second.every((field, i) => i === 5 || /^\d+$/.test(field))) {
    return 'The Zebra did not report its status';
  }
  if (+second[2]!) return 'The print head is open';
  if (+first[1]!) return 'The printer is out of labels';
  if (+first[2]!) return 'The printer is paused';
  if (+second[3]! && +second[4]!) return 'The printer is out of ribbon';
  if (+first[10]! || +first[11]!) return 'Check the print head temperature';
  if (+first[6]! || +first[9]!) return 'Check the printer settings';
  if (+first[4]! || +first[5]! || +first[7]! || +second[7]! || +second[8]!) return 'The printer is busy';
  return null;
}

async function zebraProblem(link: PrinterLink) {
  const status = await ask(link, '~HS', (s) => s.split('\x03').length >= 4);
  if (status) return readZebraStatus(status);
  const details = await ask(link, '~HQES', (s) => s.includes('\x03'));
  const flags = parseInt(/ERRORS:\s+1\s+[0-9A-F]+\s+([0-9A-F]+)/i.exec(details)?.[1] ?? '', 16);
  if (flags & 4) return 'The print head is open';
  if (flags & 1) return 'The printer is out of labels';
  if (flags & 2) return 'The printer is out of ribbon';
  return 'No status from the Zebra. Check the head, labels and power.';
}

export async function inspect(printer: PrinterTarget, link: PrinterLink) {
  if (printer.kind === 'signmaker') return { serialNumber: null, battery: null, problem: await findProblem(tape(link)) };
  const serialNumber = (await setting(link, 'device.unique_id')).toUpperCase();
  if (!ZEBRA_SERIAL.test(serialNumber)) return { serialNumber: null, battery: null, problem: 'The Zebra did not report its serial number' };
  if (printer.serialNumber && serialNumber !== printer.serialNumber) {
    return { serialNumber, battery: null, problem: 'A different Zebra answered. Check the address.' };
  }
  const dpi = await setting(link, 'head.resolution.in_dpi');
  if (/^\d+$/.test(dpi) && (dpi === '200' ? 203 : Number(dpi)) !== printer.dpi) {
    return { serialNumber, battery: null, problem: 'The resolution does not match. Check the printer’s dpi.' };
  }
  const charge = await setting(link, 'power.relative_state_of_charge');
  const power = /^\d{1,3}$/.test(charge) ? charge : await setting(link, 'power.percent_full');
  const battery = /^\d{1,3}$/.test(power) && +power <= 100 ? +power : null;
  return { serialNumber, battery, problem: await zebraProblem(link) };
}

export function commands(printer: PrinterTarget, length: number, picture: string) {
  if (typeof picture !== 'string' || picture.length > 54_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(picture)) throw new Error('Invalid bitmap');
  const data = Buffer.from(picture, 'base64');
  if (printer.kind === 'zebra' && length === 25 && printer.media === '2x1') return zebraCommands(printer.dpi, data);
  if (printer.kind === 'signmaker' && printer.connection === 'usb' && printer.media === 'tape' && printer.dpi === 203 &&
      LABEL_LENGTHS.some((mm) => length === mm)) return labelCommands(length, data);
  throw new Error('Unsupported label');
}

const unclear = (problem: string): Result => ({ outcome: 'unclear', problem });

export async function print(printer: PrinterTarget, link: PrinterLink, data: Uint8Array, deadline: number): Promise<Result> {
  const expired: Result = { outcome: 'returned', problem: 'Check the label before printing it now' };
  if (Date.now() >= deadline) return expired;
  if (printer.kind === 'signmaker') {
    const device = tape(link);
    return printTape({
      ...device,
      async send(chunk) {
        if (chunk === data && Date.now() >= deadline) throw new Error('Label expired');
        return device.send(chunk);
      },
    }, data, pause);
  }
  const before = await setting(link, 'odometer.total_label_count');
  if (Date.now() >= deadline) return expired;
  try {
    await link.write(data);
    const until = Date.now() + 45_000;
    do {
      await pause(300);
      const problem = await zebraProblem(link);
      if (problem === 'The printer is busy') continue;
      if (problem) return unclear(problem);
      if (!/^\d+$/.test(before)) break;
      const count = await setting(link, 'odometer.total_label_count');
      if (/^\d+$/.test(count) && +count > +before) return { outcome: 'printed', problem: null };
    } while (Date.now() < until);
    return unclear('The Zebra did not confirm the label count');
  } catch {
    return unclear('The connection to the Zebra broke while printing');
  }
}
