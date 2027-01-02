import type { PrinterTarget } from '../../shared/printers.js';
import { SILENT_TAB, type PrintOverview } from '../../shared/printing.js';
import { PAUSED } from '../../shared/tspl.js';
import { Icon } from '../icons.js';
import { mayWrite } from '../rights.js';

const states = { ready: 'Ready to print', attention: 'Needs attention', offline: 'Offline' };
const tones = { ready: 'text-good', attention: 'text-warn', offline: 'text-quiet' };

export function PrinterIcon({ state, class: more = '' }: { state: keyof typeof states; class?: string }) {
  return (
    <span class={`printer-${state} inline-flex align-middle ${tones[state]} ${more}`}>
      <Icon name={state} />
      <span class="unseen">{states[state]}</span>
    </span>
  );
}

export function printerState(printer: PrinterTarget) {
  if (printer.connection === 'browser' && printer.problem === SILENT_TAB) return 'attention';
  if (printer.problem?.startsWith('Cannot reach this Zebra') || !printer.online) return 'offline';
  return printer.problem ? 'attention' : 'ready';
}

function reason(printer: PrinterTarget, overview: PrintOverview, link: boolean) {
  const { connection, problem } = printer;
  const settings = (text: string) => link && mayWrite() ? <a href="/printer">{text}</a> : text;
  if (connection === 'browser' && !printer.online) {
    return settings(problem === SILENT_TAB ? 'Wake the printer tab.' : 'No computer online.');
  }
  if (!printer.online) {
    return settings(problem?.includes('revoked') ? 'Daemon access revoked.' : 'Print station offline.');
  }
  if (problem?.startsWith('Cannot reach this Zebra')) return settings('Zebra offline.');
  if (problem === 'There is no ribbon' || problem === 'The printer is out of ribbon') return 'No ribbon.';
  if (problem === 'There is no label tape') return 'No tape.';
  if (problem === 'The printer is out of labels') return 'Out of labels.';
  if (problem === 'The printer does not answer') return settings('No USB response.');
  if (problem === PAUSED) return connection === 'browser' ? settings('Printer paused.') : 'Printer paused.';
  if (problem?.startsWith('Another program on this computer')) {
    const computer = overview.computers.find((c) => c.problem === problem);
    return settings(computer ? `USB in use on ${computer.name}.` : 'USB in use.');
  }
  if (problem?.startsWith('Cannot reach this USB')) return settings('Check the USB cable.');
  if (problem === 'The printer is not connected') return settings('USB disconnected.');
  if (problem?.startsWith('It waits for a decision')) return settings(`${problem}.`);
  return problem && (/[.!?]$/.test(problem) ? problem : `${problem}.`);
}

export function PrinterHint({ printer, overview, link = false }: { printer: PrinterTarget; overview: PrintOverview; link?: boolean }) {
  const low = printer.battery !== null && printer.battery <= 20;
  const waits = printerState(printer) !== 'ready';
  if (!waits && !low) return null;
  return (
    <small class="printer-hint mt-1 block">
      {waits && <>{reason(printer, overview, link)} Labels will wait.</>}
      {low && ` ${printer.battery}% battery.`}
    </small>
  );
}
