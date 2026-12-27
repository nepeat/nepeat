import { createPortal } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { printerAddress, type PrinterTarget } from '../../shared/printers.js';
import type { PrintOverview } from '../../shared/printing.js';
import { Dialog } from '../dialog.js';
import { Icon } from '../icons.js';
import { ScanPanel } from '../scanner.js';
import { Problem } from '../ui.js';
import { AddPrinter } from './printers.js';
import './picker.css';

interface Options {
  initialId?: number;
  tapeOnly?: boolean;
  onChoose?: (printer: PrinterTarget) => void;
  reload?: () => void;
}

export function usePrinter(overview: PrintOverview | undefined, { initialId, tapeOnly, onChoose, reload }: Options = {}) {
  const first = useRef(initialId);
  first.current ??= overview?.lastPrinterId;
  const [selected, setSelected] = useState<number>();
  const printer = overview?.printers.find(({ id }) => id === (selected ?? first.current));
  const choose = (next: PrinterTarget) => {
    setSelected(next.id);
    if (!overview?.printers.some((p) => p.id === next.id && p.address === next.address && p.dpi === next.dpi)) reload?.();
    onChoose?.(next);
  };
  return { overview, printer: tapeOnly && printer?.media !== 'tape' ? undefined : printer, choose, tapeOnly };
}

type Picker = ReturnType<typeof usePrinter>;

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
    if (!overview.isAdmin) return setError(`No printer at ${address}. Ask an administrator to add it.`);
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
  const scan = (active: boolean) => {
    setScanning(active);
    onScanning?.(active);
  };
  if (!overview) return <small role="status">Loading printers…</small>;
  return (
    <div class="printer-picker">
      <label>
        <span>Printer</span>
        <select
          aria-label="Printer"
          title={printer?.name}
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
          {overview.printers.map((target) => (
            <option key={target.id} value={String(target.id)} disabled={tapeOnly && target.media !== 'tape'}>
              {target.name}{target.address && ` · ${target.address}`}
            </option>
          ))}
        </select>
      </label>
      <button type="button" class="link" onClick={() => scan(true)}>
        <Icon name="scan" />Scan or enter IP
      </button>
      {!printer && <Problem text="Printer not found. Choose another printer." />}
      {printer && printer.connection !== 'browser' && (
        <small role="status">
          {printer.media === '2x1' ? '2 × 1 in' : 'Tape'} · {printer.dpi} dpi
          {printer.battery !== null && ` · ${printer.battery}% battery`}
          {' · '}{printer.problem || (printer.online ? 'Ready' : 'Offline. Labels will wait.')}
        </small>
      )}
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
