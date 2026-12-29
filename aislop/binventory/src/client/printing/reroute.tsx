import { SMALL_LENGTH, type PrinterTarget } from '../../shared/printers.js';
import type { PrintJob, PrintOverview } from '../../shared/printing.js';
import { api } from '../api.js';
import { useContent } from '../dialog.js';
import { useAction } from '../hooks.js';
import { Problem } from '../ui.js';
import { pictureFor, stickerOf } from './label.js';
import { labelOf } from './picture.js';
import { PrinterPicker, usePrinter } from './picker.js';

const needsTape = (job: PrintJob) => !!(job.pole || job.consumable);

export async function reroute(job: PrintJob, printer: PrinterTarget, overview: PrintOverview) {
  const { id, attempt, state, printerId, stickerId } = job;
  const previous = overview.printers.find(({ id }) => id === printerId);
  const decision = { answer: 'print' as const, jobs: [{ id, attempt, state }], printerId: printer.id };
  if (needsTape(job) && printer.media !== 'tape') throw new Error('This label needs a tape printer.');
  const compatible = previous
    ? printer.kind === previous.kind && printer.dpi === previous.dpi
    : job.length !== 25 && printer.media === 'tape';
  if (job.custom || needsTape(job) || compatible) {
    return api.answerJobs(decision);
  }
  const sticker = overview.printers.find(({ id }) => id === stickerId);
  if (stickerId && !sticker) throw new Error('The printer this sticker was for is gone.');
  const label = sticker ? stickerOf(sticker) : { ...labelOf((await api.detail(job.thing.id)).thing), labelSerial: job.labelSerial };
  const { publicUrl } = await api.session();
  const picture = await pictureFor({ printer, label, publicUrl, length: SMALL_LENGTH });
  return api.answerJobs({ ...decision, ...picture });
}

export function Reroute({ job, overview, onChange, close }: {
  job: PrintJob;
  overview: PrintOverview;
  onChange: (next: PrintOverview) => void;
  close: () => void;
}) {
  const { run, busy, error } = useAction();
  const picker = usePrinter(overview, { initialId: job.printerId, tapeOnly: needsTape(job) });
  const { printer } = picker;
  useContent({ isUnsaved: false, isSending: busy });
  const change = () => run(async () => {
    if (!printer || printer.id === job.printerId) return;
    onChange(await reroute(job, printer, overview));
    close();
  });
  return (
    <>
      <p>{job.thing.name}{job.consumable && ` + ${job.consumable.name}`}</p>
      {job.state === 'unclear' && <p>Check the original printer first. The label may already have printed.</p>}
      {needsTape(job) && <p>This label needs a tape printer.</p>}
      <div inert={busy}><PrinterPicker {...picker} /></div>
      <Problem text={error} />
      <div class="buttons sticky">
        <button type="button" disabled={busy} onClick={close}>Cancel</button>
        <button type="button" class="primary" disabled={busy || !printer || printer.id === job.printerId} onClick={change}>
          {busy ? 'Sending…' : 'Send to this printer'}
        </button>
      </div>
    </>
  );
}
