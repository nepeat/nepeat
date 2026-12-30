import { createPortal, type ComponentChildren } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { BIG_LENGTH, sizeName, type PrinterTarget } from '../../shared/printers.js';
import { MAX_ANSWER_JOBS, type AnswerInput, type ItemLabel, type PrintJob, type PrintOverview } from '../../shared/printing.js';
import { isSame } from '../../shared/codes.js';
import { fullName, tagged } from '../../shared/names.js';
import { isPart, type Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { ask, Dialog, useContent } from '../dialog.js';
import { ago, countLabels } from '../format.js';
import { messageOf, useAction, useDraft } from '../hooks.js';
import { sending } from '../reload.js';
import { Icon } from '../icons.js';
import { More } from '../pages.js';
import { useOnce } from '../server.js';
import { PAGE_SIZE } from '../../shared/pages.js';
import { Name, Names, Notice, Problem, Section } from '../ui.js';
import { useComputer } from './computer.js';
import { batchOf, restoreRequests, type Requests } from './batch.js';
import { ItemLabelChoice, LabelDesign, readSent, saveSent } from './label.js';
import { useDesigns } from './pairs.js';
import { PrinterPicker, usePrinter } from './picker.js';
import { forgetNewLabel, sendNewLabel, useNewLabels, type NewLabel } from './new-label.js';
import { Reroute } from './reroute.js';

const LOOK_EVERY = 1_500;
const REPEAT_WITHIN = 8_000;

/** Asks the server again and again while the page can be seen. */
function usePrinting(enabled = true, isNeeded: () => boolean = () => true, paged = false) {
  const [overview, setOverview] = useState<PrintOverview>();
  const [pages, setPages] = useState(1);
  const [error, setError] = useState<string>();
  const request = useRef(0);
  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const next = await api.printing(paged ? pages : undefined);
      if (request.current !== mine) return;
      setOverview(next);
      setError(undefined);
    } catch (failure) {
      if (request.current === mine) setError(messageOf(failure));
    }
  }, [pages, paged]);
  useEffect(() => {
    if (!enabled) {
      setOverview(undefined);
      setError(undefined);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isActive = true;
    const look = async () => {
      if (!document.hidden && isNeeded()) await load();
      if (isActive) timer = setTimeout(look, LOOK_EVERY);
    };
    void look();
    return () => {
      isActive = false;
      request.current++;
      clearTimeout(timer);
    };
  }, [enabled, load]);
  const moreJobs = () => setPages(Math.ceil((overview?.jobs.length ?? 0) / PAGE_SIZE) + 1);
  const change = (next: PrintOverview) => {
    if (pages > 1 || next.jobs.length > PAGE_SIZE) void load();
    else setOverview(next);
  };
  return { overview, error, load, setOverview: change, moreJobs };
}

export const canPrintNow = (printer: PrinterTarget | undefined) => printer?.online && !printer.problem;

function describeJob({ state, isOld, problem, computer, createdAt }: PrintJob): string {
  switch (state) {
    case 'waiting':
      return isOld ? `Sent ${ago(createdAt)} and never printed. Do you still want it?` : 'Waiting';
    case 'printing':
      return `Printing on ${computer}`;
    case 'printed':
      return 'Printed';
    case 'failed':
      return `Failed. ${problem}`;
    case 'unclear':
      return `Unclear. ${problem}. Look at the printer: did the label come out?`;
    case 'cancelled':
      return 'Cancelled';
  }
}

const TONES: Partial<Record<PrintJob['state'], string>> = { failed: 'text-bad', unclear: 'text-warn' };

type Answer = (answer: Exclude<AnswerInput['answer'], 'stop'>, jobs: Pick<PrintJob, 'id' | 'attempt' | 'state'>[]) => void;

function* batches<T>(items: T[]) {
  for (let start = 0; start < items.length; start += MAX_ANSWER_JOBS) yield items.slice(start, start + MAX_ANSWER_JOBS);
}

type JobSummary = Pick<PrintJob, 'state' | 'isOld'>;
const isStuck = ({ state, isOld }: JobSummary) => state === 'failed' || state === 'unclear' || isOld;
const extraJobs = (overview?: PrintOverview) =>
  (overview?.moreWaiting ?? []).map((job) => ({ ...job, state: 'waiting' as const }));

interface JobProps {
  job: PrintJob;
  overview: PrintOverview;
  onChange: (next: PrintOverview) => void;
  busy: boolean;
  answer: Answer;
  /** Where it is clear which thing the label is for. */
  isAlone?: boolean;
}

const JobName = ({ job }: { job: PrintJob }) => job.custom ? <>Custom · {job.thing.name}</> : job.stickerId ? <>Printer sticker · {job.thing.name}</> : (
  <>
    <Name of={job.thing} />
    {job.consumable && <> + <Name of={job.consumable} /></>}
  </>
);

function Job({ job, overview, onChange, busy, answer, isAlone = false }: JobProps) {
  const [changing, setChanging] = useState(false);
  const { state, isOld } = job;
  const target = overview.printers.find(({ id }) => id === job.printerId);
  const needsAnswer = isStuck(job);
  return (
    <li class={`job ${isAlone ? 'flex flex-wrap items-center justify-between gap-x-4 pt-2' : 'border-b border-line py-3 in-[.labels-sent]:flex in-[.labels-sent]:flex-wrap in-[.labels-sent]:items-center in-[.labels-sent]:gap-x-4'}`}>
      {(!isAlone || job.consumable) && (
        <p class="my-1 in-[.labels-sent]:min-w-[10rem] in-[.labels-sent]:flex-1">
          <b>
            <JobName job={job} />
          </b>
        </p>
      )}
      <small class="job-target wrap-anywhere">{target?.name ?? `Printer ${job.printerId}`}{job.length === 25 && ' · 2 × 1 in'}</small>
      <p class={`${isAlone ? 'my-1' : 'my-0.5'} ${TONES[state] ?? 'text-quiet'}`}>
        {job.pole ? `Pole${job.length === BIG_LENGTH ? '' : ` · ${sizeName(job.length)}`}: ` : isAlone && job.length !== 25 && `${sizeName(job.length)} label: `}
        {describeJob(job)}{state === 'waiting' && target?.connection !== 'browser' && target?.problem && ` · ${target.problem}`}
      </p>
      {(needsAnswer || state === 'waiting') && (
        <div class={`buttons ${isAlone ? 'mt-0' : 'mt-2 in-[.labels-sent]:mt-0'}`}>
          {state === 'unclear' && (
            <button type="button" disabled={busy} onClick={() => answer('printed', [job])}>
              It came out
            </button>
          )}
          {needsAnswer && (
            <button type="button" disabled={busy} onClick={() => answer('print', [job])}>
              {isOld ? 'Print it now' : 'Print it again'}
            </button>
          )}
          {overview.printers.some(({ id }) => id !== job.printerId) && (
            <button type="button" disabled={busy} onClick={() => setChanging(true)}>Change printer</button>
          )}
          {changing && createPortal(
            <Dialog title="Change printer" focusNothing onClose={() => setChanging(false)}>
              {(_, finish) => <Reroute job={job} overview={overview} onChange={onChange} close={finish} />}
            </Dialog>,
            document.body,
          )}
          <button type="button" disabled={busy} onClick={() => answer('cancel', [job])}>
            {state === 'waiting' ? 'Cancel' : 'Forget it'}
          </button>
        </div>
      )}
    </li>
  );
}

function useAnswer(onChange: (next: PrintOverview) => void) {
  const { busy, error, run } = useAction();
  const answer: Answer = (answer, jobs) =>
    void run(async () => {
      for (const batch of batches(jobs)) {
        onChange(await api.answerJobs({ answer, jobs: batch.map(({ id, attempt, state }) => ({ id, attempt, state })) }));
      }
    });
  return { busy, error, answer };
}

/** In one line, what is still going on with labels that were sent, or undefined when nothing is. */
function describeJobs(jobs: readonly JobSummary[]): string | undefined {
  const parts: [string, (job: JobSummary) => boolean][] = [
    ['failed', ({ state }) => state === 'failed'],
    ['unclear', ({ state }) => state === 'unclear'],
    ['never printed', ({ isOld }) => isOld],
    ['printing', ({ state }) => state === 'printing'],
    ['waiting', ({ state, isOld }) => state === 'waiting' && !isOld],
  ];
  const known = parts.map(([name, is]) => [jobs.filter(is).length, name] as const).filter(([count]) => count > 0);
  return known.length > 0 ? known.map((part) => part.join(' ')).join(', ') : undefined;
}

export function useSentLabels(overview?: PrintOverview, sent: number[] = []) {
  const section = useRef<HTMLDivElement>(null);
  const jobs = [...(overview?.jobs ?? []), ...extraJobs(overview)];
  const printed = jobs.filter(({ id, state }) => state === 'printed' && sent.includes(id)).length;
  const news = describeJobs(jobs) ?? (sent.length > 0 ? `${printed} of ${sent.length} printed` : undefined);
  const link = news && (
    <button
      type="button"
      class={`link flex items-center gap-1 font-semibold [&>.icon]:w-4 [&>.icon]:rotate-90 ${jobs.some(isStuck) ? 'text-bad' : ''}`}
      onClick={() => {
        section.current?.focus({ preventScroll: true });
        section.current?.scrollIntoView();
      }}
    >
      Sent: {news}
      <Icon name="chevron" />
    </button>
  );
  return { section, link };
}

interface JobsProps {
  moreJobs?: () => void;
  overview: PrintOverview;
  onChange: (next: PrintOverview) => void;
  /** Keeps labels that this page is still sending from coming after those that are cancelled. */
  onCancelAll?: () => void;
}

const RECENT = 3;

/** Keep every outstanding job above the finished labels. */
export function Jobs({ overview, onChange, onCancelAll, moreJobs }: JobsProps) {
  const { busy, error, answer } = useAnswer(onChange);
  const [expanded, setExpanded] = useState(false);
  const { jobs } = overview;
  const total = overview.jobTotal ?? jobs.length;
  const moreWaiting = extraJobs(overview);
  if (jobs.length === 0) return null;
  const waiting = [
    ...jobs.filter((job) => job.state === 'waiting'),
    ...moreWaiting,
  ].reverse();
  const old = waiting.filter((job) => job.isOld);
  const finished = jobs.filter(({ state }) => state === 'printed' || state === 'cancelled');
  const active = jobs.filter((job) => !isStuck(job) && (job.state === 'printing' || job.state === 'waiting'));
  const shown = [...jobs.filter(isStuck), ...active, ...(expanded || total > PAGE_SIZE ? finished : finished.slice(0, RECENT))];
  const toggle = total <= PAGE_SIZE && finished.length > RECENT && (
    <button type="button" class="link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? 'Show fewer' : `Show ${finished.length - RECENT} more`}
    </button>
  );
  return (
    <Section title="Sent labels" action={toggle}>
      <Problem text={error} />
      {(waiting.length > 1 || moreWaiting.length > 0) && (
        <div class="buttons">
          {(old.length > 1 || moreWaiting.some((job) => job.isOld)) && (
            <button type="button" disabled={busy} onClick={() => answer('print', old)}>
              {old.length === 1 ? 'Print the old one' : `Print all ${old.length} old ones`}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              onCancelAll?.();
              answer('cancel', waiting);
            }}
          >
            {waiting.length === 1 ? 'Cancel the one that waits' : `Cancel all ${waiting.length} that wait`}
          </button>
        </div>
      )}
      <ul class="jobs">
        {shown.map((job) => (
          <Job key={`${job.id}/${job.attempt}/${job.state}`} job={job} overview={overview} onChange={onChange} busy={busy} answer={answer} />
        ))}
      </ul>
      {total > PAGE_SIZE && moreJobs && <More shown={shown.length} total={total} onMore={moreJobs} />}
    </Section>
  );
}

/** A level belongs to the place of its shelf too, and what stands on it to the shelf. */
const isAbout = ({ things }: NewLabel, code: string) =>
  things.some((thing) => {
    const [around, next] = [...thing.path].reverse();
    return [thing, around, around && [thing, around].some(isPart) ? next : undefined].some((each) => isSame(each?.id, code));
  });

/** What a message is about: the label of one thing, or all that one save added. */
const describeLabels = ({ things }: NewLabel) => (things.length === 1 ? `The label of ${fullName(things[0]!)}` : `The ${things.length} labels`);

/**
 * What became of the labels of things that were just added: the last one, and every one that could not be sent. The
 * page of a thing shows those of the thing and of what was put in it.
 */
export function AddedLabels({ on }: { on?: string }) {
  const labels = useNewLabels().filter((label) => !on || isAbout(label, on));
  const shown = labels.filter(({ problem }, index) => problem || index === labels.length - 1);
  return (
    <>
      {shown.map((label) => (
        <NewLabelNotice key={label.key} label={label} />
      ))}
    </>
  );
}

function NewLabelNotice({ label }: { label: NewLabel }) {
  const { things } = label;
  const name = fullName(things[0]!);
  const isOne = things.length === 1;
  if (label.job !== undefined) return <SentLabel key={label.job} label={label} />;
  if (!label.problem) return <Notice tone="good">Sending {isOne ? <Names text={`the label of ${name}`} /> : `${things.length} labels`}…</Notice>;
  return (
    <Notice tone="bad">
      <p>
        {isOne
          ? <Names text={`${name} is saved, but its label could not be sent.`} />
          : `Everything is saved, but ${label.remaining()} of ${things.length} labels could not be sent.`}{' '}
        {label.problem}
      </p>
      <div class="buttons">
        <button type="button" class="primary" disabled={label.isSending} onClick={() => void sendNewLabel(label)}>
          {label.isSending ? 'Sending…' : 'Try again'}
        </button>
        <button type="button" disabled={label.isSending} onClick={() => forgetNewLabel(label)}>
          Forget it
        </button>
      </div>
    </Notice>
  );
}

/** The corner takes over when the label needs someone, and when this page is left. */
function SentLabel({ label }: { label: NewLabel }) {
  const { overview } = usePrinting();
  useEffect(() => () => forgetNewLabel(label), []);
  const what = <Names text={describeLabels(label)} />;
  const [were, wait] = label.things.length === 1 ? ['was', 'waits'] : ['were', 'wait'];
  const job = overview?.jobs.find(({ id }) => id === label.job);
  if (!job) return <Notice tone="good">{what} {were} sent to {label.printer.name}.</Notice>;
  if (isStuck(job)) return null;
  if (job.state !== 'waiting') return <Notice tone="good">{what}: {describeJob(job)}.</Notice>;
  const printer = overview?.printers.find(({ id }) => id === job.printerId);
  if (printer && canPrintNow(printer)) return <Notice tone="good">{what} {were} sent to {printer.name}.</Notice>;
  if (printer?.connection !== 'browser') return <Notice tone="warn">{what} {wait} for {printer?.name ?? label.printer.name}.</Notice>;
  return <Notice tone="warn">{what} {wait} until a computer with the label printer is ready.</Notice>;
}

/** Draws and sends labels one after the other, for the Print labels page and for the dialog of one thing. */
export function useLabelSender(things: Thing[], publicUrl: string | undefined, onCombine?: (id: string) => void) {
  const { overview, error: loadError, load, setOverview, moreJobs } = usePrinting(true, undefined, true);
  const { busy, error, run } = useAction();
  const picker = usePrinter(overview, { reload: load });
  const { printer } = picker;
  const designs = useDesigns(things, printer?.media === 'tape', { onCombine });
  const { length, designFor } = designs;
  const [sent, setSent] = useState(0);
  const [jobs, setJobs] = useState<number[]>([]);
  /** Of the labels that are not all sent yet. The job is there once the server has it. */
  const [pending] = useDraft<Requests>('print requests', {}, restoreRequests);
  const last = useRef<{ batch: string; at: number }>(undefined);
  const isStopped = useRef(false);
  const [override, setOverride] = useState<ItemLabel>();
  const itemLabel = override ?? overview?.defaultItemLabel ?? 'serial';
  const choice = things.some((thing) => thing.serialNumber && !designFor(thing.id)) &&
    <ItemLabelChoice value={itemLabel} onChange={setOverride} />;
  const batch = printer && batchOf(things.map((thing) => ({ thing, design: designFor(thing.id) })), printer, length, pending, itemLabel);

  const send = async () => {
    if (busy || !batch || !publicUrl || designs.invalid) return;
    if (last.current?.batch === batch.key && Date.now() - last.current.at < REPEAT_WITHIN) {
      const again = await ask({
        question: 'Send another copy?',
        note: `Just sent ${countLabels(things.length)} to ${batch.printer.name}.`,
        yes: 'Send again',
        isHarmless: true,
      });
      if (!again) return;
    }
    await run(async () => {
      last.current = undefined;
      isStopped.current = false;
      const done = sending('your labels');
      try {
        await batch.send(publicUrl, (index) => {
          if (isStopped.current) return false;
          setSent(index + 1);
          return true;
        }, (job) => setJobs((before) => [...before, job]));
        if (!isStopped.current) await load();
      } catch (failure) {
        if (!isStopped.current) throw failure;
      } finally {
        done();
      }
      if (isStopped.current) {
        for (const requests of batches(batch.attempted())) setOverview(await api.answerJobs({ answer: 'stop', requests }));
      } else last.current = { batch: batch.key, at: Date.now() };
      batch.clear();
    });
  };

  /** Sends no more, and cancels those that wait. */
  const stop = () => void (isStopped.current = true);
  const unsent = batch?.remaining() ?? things.length;

  return { overview, setOverview, moreJobs, loadError, picker, ...designs, itemLabel, choice, send, stop, unsent, busy, sent, jobs, error };
}

/** Prints the label of one thing without leaving its page. */
export const PrintDialog = ({ thing, onClose }: { thing: Thing; onClose: () => void }) => (
  <Dialog
    title="Print the label"
    action={<a href={`/labels?codes=${thing.code}`}>Print several</a>}
    focusNothing
    onClose={onClose}
  >
    {(close) => <OneLabel thing={thing} close={close} />}
  </Dialog>
);

function OneLabel({ thing, close }: { thing: Thing; close: () => void }) {
  const { data: session, error: sessionError } = useOnce(['session'], api.session);
  const publicUrl = session?.publicUrl;
  const sender = useLabelSender([thing], publicUrl);
  const { printer } = sender.picker;
  const design = sender.designFor(thing.id);
  const { overview, setOverview, loadError, length, setLength, bigOnly, send, busy, jobs: sent, error } = sender;
  const { busy: isAnswering, error: answerError, answer } = useAnswer(setOverview);
  const isSending = busy || isAnswering;
  useContent({ isUnsaved: false, isSending });
  const top = useRef<HTMLDivElement>(null);
  const jobs = (overview?.jobs ?? []).filter(
    ({ id, thing: { id: labelled }, consumable, state }) =>
      (labelled === thing.id || consumable?.id === thing.id) && (sent.includes(id) || (state !== 'printed' && state !== 'cancelled')),
  );
  useEffect(() => {
    if (sent.length > 0) top.current?.closest('dialog')?.scrollTo(0, 0);
  }, [sent.length]);
  return (
    <>
      <div class="print-parts [@media(max-height:40rem)]:[&>.choice]:mt-2 [&_.choice_label>span]:px-3" ref={top} inert={busy}>
        <div class="print-state">
          <PrinterPicker {...sender.picker} />
          <Problem text={loadError} />
          <div role="status">
            <ul class="jobs">
              {overview && jobs.map((job) => (
                <Job key={`${job.id}/${job.attempt}/${job.state}`} job={job} overview={overview} onChange={setOverview} busy={isAnswering} answer={answer} isAlone />
              ))}
            </ul>
          </div>
        </div>
        {printer && (
          <LabelDesign printer={printer} thing={thing} design={design} publicUrl={publicUrl} length={length} onLength={setLength} bigOnly={bigOnly} itemLabel={sender.itemLabel}>
            {sender.choice}
            {sender.share(thing.id)}
            <Problem text={sender.pairError} />
          </LabelDesign>
        )}
      </div>
      <Problem text={sessionError ?? error ?? answerError} />
      <div class="buttons sticky [@media(max-height:40rem)]:mt-0">
        <button type="button" class="flex-none" disabled={isSending} onClick={close}>
          Close
        </button>
        <button type="button" class="primary" disabled={!printer || !publicUrl || sender.invalid || isAnswering} onClick={send}>
          {busy ? 'Sending…' : canPrintNow(printer) ? 'Send to the printer' : 'Send, to print later'}
        </button>
      </div>
    </>
  );
}

function describeComputer({ printing, problem, isOnline, isWaitingForTab }: ReturnType<typeof useComputer>) {
  if (isWaitingForTab) return null;
  if (printing) return `printing ${printing}`;
  return problem ?? (isOnline ? null : 'no connection to the server');
}

/** Stays in the corner of every page: the printer of this computer, and labels sent from here that need someone. */
export function PrintCorner({ path, children }: { path: string; children?: ComponentChildren }) {
  const computer = useComputer();
  useEffect(() => computer.printing ? sending('the label being printed') : undefined, [computer.printing]);
  const checked = useRef<number[]>([]);
  const { overview } = usePrinting(true, () => {
    checked.current = readSent();
    return checked.current.length > 0;
  });
  const sent = new Set(readSent());
  const jobs = (overview?.jobs ?? []).filter((job) => sent.has(job.id));
  useEffect(() => {
    if (!overview) return;
    const finished = new Set(checked.current);
    for (const { id, state } of overview.jobs) if (state !== 'printed' && state !== 'cancelled') finished.delete(id);
    for (const { id } of overview.moreWaiting ?? []) finished.delete(id);
    if (finished.size > 0) saveSent(readSent().filter((id) => !finished.has(id)));
  }, [overview]);

  const stuck = jobs.find(isStuck);
  const target = stuck && overview?.printers.find(({ id }) => id === stuck.printerId);
  const isShownOnPage = (label: NewLabel) => isAbout(label, path.slice(1)) || path.startsWith('/stow');
  const unsent = useNewLabels().find((label) => label.problem && !isShownOnPage(label));
  const activity = computer.settings.takesJobs && describeComputer(computer);
  return (
    <div class="corner">
      {stuck && path !== '/labels' && path !== '/printer' && (
        <div role="alert">
          <a class="corner-bad" href="/labels">
            {target && target.connection !== 'browser' && `${target.name} · `}
            <JobName job={stuck} />: {describeJob(stuck)}
          </a>
        </div>
      )}
      {unsent && (
        <div role="alert">
          <a class="corner-bad" href={`/${unsent.things[0]!.code}`}>
            {unsent.things.length === 1
              ? <Names text={`${tagged(unsent.things[0]!)}: Its label could not be sent.`} />
              : `${unsent.remaining()} labels could not be sent.`}
          </a>
        </div>
      )}
      {activity && path !== '/printer' && path !== '/labels' && (
        <a class={computer.printing ? 'corner-good' : 'corner-warn'} href="/printer">
          Label printer: {activity}
        </a>
      )}
      {children}
    </div>
  );
}

export { describeComputer, usePrinting };
