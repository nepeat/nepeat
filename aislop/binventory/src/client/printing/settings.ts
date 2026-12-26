import {
  ASK_DETAILS,
  ASK_FEED_LIMIT,
  ASK_SETTINGS,
  ASK_STATUS,
  feedLimitCommand,
  readFeedLimit,
  SETTINGS_END,
} from '../../shared/tspl.js';
import type { PrinterLink } from './link.js';

const NO_ANSWER = 'no answer';
const read = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const hasEnded = (answer: Uint8Array) => read(answer).includes(SETTINGS_END);

/** How many dots the printer feeds at most to look for a gap. Null when it does not tell. */
export async function askFeedLimit(link: PrinterLink): Promise<number | null> {
  const answer = await link.ask(ASK_FEED_LIMIT, hasEnded);
  return answer && readFeedLimit(read(answer));
}

/** Moves no tape. Returns what the printer says afterwards. */
export async function setFeedLimit(link: PrinterLink, dots: number): Promise<number | null> {
  await link.send(new TextEncoder().encode(feedLimitCommand(dots)));
  return askFeedLimit(link);
}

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
  const settings = await link.ask(ASK_SETTINGS, hasEnded);
  if (!settings) return [...lines, `SETTINGS = ${NO_ANSWER}`].join('\n');
  const text = read(settings).replace(/\r/g, '').trimEnd();
  return [...lines, text, ...(text.endsWith(SETTINGS_END) ? [] : ['The answer stopped here.'])].join('\n');
}
