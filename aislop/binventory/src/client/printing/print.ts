import { printTape } from '../../shared/print-tape.js';
import type { PrinterLink } from './link.js';
import { pause } from './pause.js';

export { findProblem, type Result } from '../../shared/print-tape.js';
export const printLabel = (link: PrinterLink, commands: Uint8Array) => printTape(link, commands, pause);
