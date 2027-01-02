import { createPortal } from 'preact';
import { useId, useRef, useState } from 'preact/hooks';
import { printerAddress, type PrinterTarget } from '../../shared/printers.js';
import type { PrintOverview } from '../../shared/printing.js';
import { Dialog } from '../dialog.js';
import { Icon } from '../icons.js';
import { ScanPanel } from '../scanner.js';
import { Problem } from '../ui.js';
import { AddPrinter } from './printers.js';
import { PrinterHint, PrinterIcon, printerState } from './status.js';

interface Options {
  initialId?: number;
  selection?: { printerId: number | undefined; choosePrinter: (id: number) => void };
  tapeOnly?: boolean;
  onChoose?: (printer: PrinterTarget) => void;
  reload?: () => void;
}

export function usePrinter(overview: PrintOverview | undefined, { initialId, selection, tapeOnly, onChoose, reload }: Options = {}) {
  const first = useRef(initialId);
  first.current ??= overview?.lastPrinterId;
  const [selected, setSelected] = useState<number>();
  const printer = overview?.printers.find(({ id }) => id === (selection?.printerId ?? selected ?? first.current));
  const choose = (next: PrinterTarget) => {
    if (selection) selection.choosePrinter(next.id);
    else setSelected(next.id);
    if (!overview?.printers.some((p) => p.id === next.id && p.address === next.address && p.dpi === next.dpi)) reload?.();
    onChoose?.(next);
  };
  return { overview, printer: tapeOnly && printer?.media !== 'tape' ? undefined : printer, choose, tapeOnly };
}

type Picker = ReturnType<typeof usePrinter>;

const printerName = (printer: PrinterTarget) =>
  printer.address ? `${printer.name} · ${printer.address}` : printer.name;

function ScanPrinter({ overview, choose, tapeOnly, close }: Pick<Picker, 'choose' | 'tapeOnly'> & {
  overview: PrintOverview;
  close: () => void;
}) {
  const [error, setError] = useState<string>();
  const [missing, setMissing] = useState<string>();
  const select = (printer: PrinterTarget) => {
    if (tapeOnly && printer.media !== 'tape') return setError('This label needs a tape printer.');
    choose(printer);
    close();
  };
  const find = (text: string) => {
    const address = printerAddress(text);
    const code = text.trim().toLowerCase();
    const matches = overview.printers.filter((printer) => address ? printer.address === address : `prn-${printer.id}` === code);
    setMissing(undefined);
    if (matches.length === 1) return select(matches[0]!);
    if (matches.length > 1) return setError('Several printers use this address. Choose one from the list.');
    if (!address) return setError('No matching printer. Scan its sticker or enter its IP address.');
    if (!overview.isAdmin) return setError(`No printer at ${address}. Ask an owner of this space to add it.`);
    setError(undefined);
    setMissing(address);
  };
  return (
    <>
      {missing ? (
        <>
          <p>No printer at {missing}.</p>
          <AddPrinter address={missing} onAdded={select} overview={overview} />
          <button type="button" class="link" onClick={() => setMissing(undefined)}>Scan again</button>
        </>
      ) : (
        <ScanPanel printer label="Printer code or IP address" button="Choose" onCode={find} />
      )}
      <Problem text={error} />
    </>
  );
}

export function PrinterPicker({ overview, printer, choose, tapeOnly, onScanning }: Picker & {
  onScanning?: (active: boolean) => void;
}) {
  const [scanning, setScanning] = useState(false);
  const status = useId();
  const scan = (active: boolean) => {
    setScanning(active);
    onScanning?.(active);
  };
  if (!overview) return <small role="status">Loading printers…</small>;
  return (
    <div class="mt-3 flex min-w-0 flex-wrap items-start gap-x-3 wrap-anywhere in-[.print-state]:[@media(max-height:40rem)]:mt-1 [&>[role=alert]]:mt-3 [&>[role=alert]]:basis-full">
      <div class="flex min-w-0 flex-[1_1_21rem] gap-2">
        <label class="leading-touch in-[.print-state]:[@media(max-height:40rem)]:hidden" for={`${status}-select`}>Printer</label>
        <div class="printer-select relative min-w-0 flex-1">
          <select
            id={`${status}-select`}
            class="peer absolute inset-x-0 top-0 h-touch min-h-touch cursor-pointer text-base opacity-0"
            aria-label="Printer"
            aria-describedby={status}
            title={printer && printerName(printer)}
            value={String(printer?.id ?? '')}
            onKeyDown={(event) => {
              if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey) event.preventDefault();
            }}
            onChange={(event) => {
              const next = overview.printers.find(({ id }) => id === Number(event.currentTarget.value));
              if (next) choose(next);
            }}
          >
            {!printer && <option value="" disabled>Choose a printer</option>}
            {overview.printers.map((target) => {
              const state = printerState(target);
              return (
                <option key={target.id} value={String(target.id)} disabled={tapeOnly && target.media !== 'tape'}>
                  {printerName(target)}{state === 'offline' ? ' · offline' : state === 'attention' && ' · needs attention'}
                </option>
              );
            })}
          </select>
          <span class={`printer-value pointer-events-none flex h-touch items-center justify-between gap-2 rounded-md border-[1.5px] border-line bg-surface peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ink [&>.icon]:size-4 [&>.icon]:rotate-90 ${printer ? 'pr-3 pl-10' : 'px-3'}`} aria-hidden="true">
            <span class="truncate">{printer ? printerName(printer) : 'Choose a printer'}</span>
            <Icon name="chevron" />
          </span>
          <div id={status} role="status" aria-atomic="true">
            {printer && <>
              <PrinterIcon class="pointer-events-none absolute top-0 left-3 h-touch items-center" state={printerState(printer)} />
              <PrinterHint printer={printer} overview={overview} link />
            </>}
          </div>
        </div>
      </div>
      <button type="button" class="link flex min-h-touch items-center gap-2" onClick={() => scan(true)}>
        <Icon name="scan" />Scan or enter IP
      </button>
      {!printer && <Problem text="Printer not found. Choose another printer." />}
      {scanning && createPortal(
        <Dialog class="printer-scan" title="Choose a printer" focusNothing onClose={() => scan(false)}>
          {(close, finish) => (
            <>
              <ScanPrinter overview={overview} choose={choose} tapeOnly={tapeOnly} close={finish} />
              <div class="buttons">
                <button type="button" onClick={close}>Cancel</button>
              </div>
            </>
          )}
        </Dialog>,
        document.body,
      )}
    </div>
  );
}
