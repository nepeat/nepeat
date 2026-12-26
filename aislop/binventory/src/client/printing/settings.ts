import { ASK_DETAILS, ASK_SETTINGS, ASK_STATUS, SETTINGS_END } from '../../shared/tspl.js';
import type { PrinterLink } from './link.js';

const NO_ANSWER = 'no answer';
const read = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** What the printer says about itself, as text for a person to copy. Moves no tape and changes nothing. */
export async function readPrinter(link: PrinterLink): Promise<string> {
  const status = await link.ask(ASK_STATUS);
  const details = await link.ask(ASK_DETAILS, (answer) => read(answer).endsWith('\n'));
  const lines = [
    new Date().toISOString(),
    `STATUS = ${status ? Array.from(status, (byte) => byte.toString(16).padStart(2, '0')).join(' ') : NO_ANSWER}`,
    `DETAILS = ${details ? read(details).replace(/[^ -~]/g, '') : NO_ANSWER}`,
  ];
  // A printer that is not ready would keep the question and answer it later, in place of its status.
  if (status?.[0] !== 0) return [...lines, 'The printer tells its settings only when it is ready.'].join('\n');
  const settings = await link.ask(ASK_SETTINGS, (answer) => read(answer).includes(SETTINGS_END));
  if (!settings) return [...lines, `SETTINGS = ${NO_ANSWER}`].join('\n');
  const text = read(settings).replace(/\r/g, '').trimEnd();
  return [...lines, text, ...(text.endsWith(SETTINGS_END) ? [] : ['The answer stopped here.'])].join('\n');
}
