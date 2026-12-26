import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { LABEL_LENGTHS, type AnswerInput, type PrintJob, type PrintOverview } from '../../shared/printing.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { ago } from '../format.js';
import { messageOf, useAction, useSaved } from '../hooks.js';
import { Choice, Notice, Problem, Section, Tag } from '../ui.js';
import { canUsePrinter, useComputer } from './computer.js';
import { drawLabel, readPicture } from './picture.js';

const LOOK_EVERY = 1_500;
const LENGTH_NAMES = { 100: '100 mm', 75: '75 mm, for small bins', 42: '42 mm, code only' } as const;
const SENT = 'sent-labels';

const readSent = (): number[] => {
  try {
    return JSON.parse(localStorage.getItem(SENT) ?? '[]') as number[];
  } catch {
    return [];
  }
};
const saveSent = (jobs: number[]) => localStorage.setItem(SENT, JSON.stringify(jobs));

/** Asks the server again and again while the page can be seen. */
function usePrinting(isNeeded: () => boolean = () => true) {
  const [overview, setOverview] = useState<PrintOverview>();
  const [error, setError] = useState<string>();
  const load = useCallback(async () => {
    try {
      setOverview(await api.printing());
      setError(undefined);
    } catch (failure) {
      setError(messageOf(failure));
    }
  }, []);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isActive = true;
    const look = async () => {
      if (!document.hidden && isNeeded()) await load();
      if (isActive) timer = setTimeout(look, LOOK_EVERY);
    };
    void look();
    return () => {
      isActive = false;
      clearTimeout(timer);
    };
  }, []);
  return { overview, error, load, setOverview };
}

export function Computers({ overview }: { overview: PrintOverview }) {
  const { computers } = overview;
  if (computers.length === 0) {
    return (
      <Notice tone="warn">
        No computer is ready to print. Labels you send wait until binventory is open on the computer with the label
        printer.
      </Notice>
    );
  }
  return (
    <>
      {computers.map(({ name, problem }) => (
        <Notice key={name} tone={problem ? 'warn' : 'good'}>
          {problem ? `${name} cannot print now. ${problem}.` : `${name} is ready to print.`}
        </Notice>
      ))}
    </>
  );
}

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

const TONES: Partial<Record<PrintJob['state'], string>> = { failed: 'badge-bad', unclear: 'badge-warn' };

type Answer = (answer: AnswerInput['answer'], jobs: PrintJob[]) => void;

function Job({ job, busy, answer }: { job: PrintJob; busy: boolean; answer: Answer }) {
  const { state, isOld, thing } = job;
  const needsAnswer = state === 'failed' || state === 'unclear' || isOld;
  return (
    <li class="job">
      <p>
        <Tag code={thing.code} /> <b>{thing.name}</b>
      </p>
      <p class={`job-state ${TONES[state] ?? ''}`}>{describeJob(job)}</p>
      {(needsAnswer || state === 'waiting') && (
        <div class="buttons">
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
          <button type="button" disabled={busy} onClick={() => answer('cancel', [job])}>
            {state === 'waiting' ? 'Cancel' : 'Forget it'}
          </button>
        </div>
      )}
    </li>
  );
}

export function Jobs({ overview, onChange }: { overview: PrintOverview; onChange: (next: PrintOverview) => void }) {
  const { busy, error, run } = useAction();
  const { jobs } = overview;
  if (jobs.length === 0) return null;
  const answer: Answer = (answer, jobs) =>
    void run(async () => {
      const seen = jobs.map(({ id, attempt }) => ({ id, attempt }));
      onChange(await api.answerJobs({ answer, jobs: seen }));
    });
  const waiting = jobs.filter((job) => job.state === 'waiting');
  const old = waiting.filter((job) => job.isOld);
  return (
    <Section title="Sent labels">
      <Problem text={error} />
      {waiting.length > 1 && (
        <div class="buttons">
          {old.length > 1 && (
            <button type="button" disabled={busy} onClick={() => answer('print', old)}>
              Print all {old.length} old ones
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => answer('cancel', waiting)}>
            Cancel all {waiting.length} that wait
          </button>
        </div>
      )}
      <ul class="jobs">
        {jobs.map((job) => (
          <Job key={job.id} job={job} busy={busy} answer={answer} />
        ))}
      </ul>
    </Section>
  );
}

/** Sends labels to the computer that has the label printer, and shows what happens to them. */
export function LabelPrinter({ things, publicUrl }: { things: Thing[]; publicUrl: string | undefined }) {
  const { overview, error: loadError, load, setOverview } = usePrinting();
  const { busy, error, run } = useAction();
  const [settings, save] = useSaved('label-printer', { length: 100 as number });
  const [sent, setSent] = useState(0);
  const preview = useRef<HTMLCanvasElement>(null);
  const requests = useRef(new Map<string, string>());
  const length = LABEL_LENGTHS.find((option) => option === settings.length) ?? 100;
  const first = things[0];
  const isReady = overview?.computers.some(({ problem }) => problem === null);

  useEffect(() => {
    if (first && publicUrl && preview.current) void drawLabel(preview.current, first, publicUrl, length);
  }, [first?.code, publicUrl, length]);

  const sendAll = () =>
    run(async () => {
      const canvas = document.createElement('canvas');
      for (const [index, thing] of things.entries()) {
        setSent(index + 1);
        await drawLabel(canvas, thing, publicUrl!, length);
        const key = `${thing.code}/${length}`;
        // Kept until the server has answered, so that trying again after a lost answer does not make a second job.
        const request = requests.current.get(key) ?? crypto.randomUUID();
        requests.current.set(key, request);
        const { id } = await api.sendLabel({ request, thing: thing.code, length, picture: readPicture(canvas) });
        requests.current.delete(key);
        saveSent([...readSent(), id]);
      }
      await load();
    });

  const count = `${things.length} ${things.length === 1 ? 'label' : 'labels'}`;
  return (
    <>
      <Section title="Label printer" action={canUsePrinter && <a href="/printer">Printer on this computer</a>}>
        {overview ? <Computers overview={overview} /> : <Problem text={loadError} />}
        {first && publicUrl && (
          <>
            <Choice
              label="Length"
              value={String(length)}
              options={LABEL_LENGTHS.map((option) => [String(option), LENGTH_NAMES[option]])}
              onChange={(next) => save({ length: Number(next) })}
            />
            <canvas ref={preview} class="label-preview" role="img" aria-label={`Label for ${first.code}`} />
            <div class="buttons">
              <button type="button" class="primary wide" disabled={busy} onClick={sendAll}>
                {busy ? `Sending ${sent} of ${things.length}` : isReady ? `Send ${count} to the printer` : `Send ${count}, to print later`}
              </button>
            </div>
            <Problem text={error} />
          </>
        )}
      </Section>
      {overview && <Jobs overview={overview} onChange={setOverview} />}
    </>
  );
}

function describeComputer({ printing, problem, isOnline, isWaitingForTab }: ReturnType<typeof useComputer>) {
  if (isWaitingForTab) return 'another tab prints the labels';
  if (printing) return `printing ${printing}`;
  return problem ?? (isOnline ? 'ready' : 'no connection to the server');
}

/** Stays in the corner of every page: the printer of this computer, and labels sent from here that need someone. */
export function PrintCorner({ path }: { path: string }) {
  const computer = useComputer();
  const { overview } = usePrinting(() => readSent().length > 0);
  const sent = readSent();
  const jobs = (overview?.jobs ?? []).filter((job) => sent.includes(job.id));
  useEffect(() => {
    const open = jobs.filter(({ state }) => state !== 'printed' && state !== 'cancelled').map(({ id }) => id);
    if (overview && open.length < sent.length) saveSent(open);
  }, [overview]);

  const stuck = jobs.find((job) => job.state === 'failed' || job.state === 'unclear' || job.isOld);
  const isPrintingHere = computer.settings.takesJobs;
  const isWell = isPrintingHere && computer.isOnline && !computer.problem;
  return (
    <div class="corner no-print">
      {stuck && path !== '/labels' && (
        <div role="alert">
          <a class="corner-bad" href="/labels">
            {stuck.thing.code}: {describeJob(stuck)}
          </a>
        </div>
      )}
      {isPrintingHere && path !== '/printer' && (
        <a class={isWell ? 'corner-good' : 'corner-warn'} href="/printer">
          Label printer: {describeComputer(computer)}
        </a>
      )}
    </div>
  );
}

export { describeComputer, usePrinting };
