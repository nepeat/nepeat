import { useState } from 'preact/hooks';
import type { ItemLabel } from '../../shared/printing.js';
import { PAUSED, SHORT_FEED_LIMIT, USUAL_FEED_LIMIT } from '../../shared/tspl.js';
import { api } from '../api.js';
import { useAction } from '../hooks.js';
import {
  canUsePrinter,
  connectPrinter,
  continuePrinter,
  forgetPrinter,
  printTestLabel,
  readPrinter,
  renameComputer,
  restoreFeed,
  shortenFeed,
  takeJobs,
  useComputer,
} from '../printing/computer.js';
import { Jobs, usePrinting, useSentLabels } from '../printing/jobs.js';
import { ItemLabelChoice } from '../printing/label.js';
import { Printers } from '../printing/printers.js';
import { PrinterIcon } from '../printing/status.js';
import type { Result } from '../printing/print.js';
import { Field, Notice, Problem, Section, useTitle } from '../ui.js';

const describeTest = ({ outcome, problem }: Result) =>
  outcome === 'printed' ? 'The printer says the test label is done.' : `${problem}${problem?.endsWith('.') ? '' : '.'}`;

const describeLimit = (dots: number) => `${dots} dots (${Math.round(dots / 8)} mm)`;

function BlankTape() {
  const { settings, problem, printing, feedLimit, hasForgottenLimit } = useComputer();
  const { busy, error, run } = useAction();
  if (feedLimit === undefined) return null;
  const before = settings.feedLimitBefore ?? (feedLimit === SHORT_FEED_LIMIT ? USUAL_FEED_LIMIT : null);
  const cannotChange = busy || problem !== null || printing !== null;

  return (
    <Section title="Blank tape after loading">
      <p>
        After a roll is loaded, the printer probably feeds blank tape to look for a gap. A shorter limit should waste less
        of it, and must be put back for labels with gaps.
      </p>
      <Problem text={error} />
      {feedLimit === null ? (
        <p>This printer does not tell its limit, so it cannot be changed here.</p>
      ) : (
        <>
          <p>
            The limit is <b>{describeLimit(feedLimit)}</b>.
            {before !== null && before !== feedLimit && ` It was ${describeLimit(before)}.`}
            {hasForgottenLimit && feedLimit === SHORT_FEED_LIMIT && ' The printer had forgotten it, so this computer set it again.'}
          </p>
          <div class="buttons">
            {feedLimit !== SHORT_FEED_LIMIT && (
              <button type="button" disabled={cannotChange} onClick={() => run(shortenFeed)}>
                Shorten it to {describeLimit(SHORT_FEED_LIMIT)}
              </button>
            )}
            {before !== null && before !== feedLimit && (
              <button type="button" disabled={cannotChange} onClick={() => run(() => restoreFeed(before))}>
                Put back {describeLimit(before)}
              </button>
            )}
          </div>
          <p>
            <small>
              This moves no tape. If the printer forgets the short limit when it is turned off, this computer sets it again.
              If the printer reports a fault after loading, turn it off and on, then put the old limit back.
            </small>
          </p>
        </>
      )}
    </Section>
  );
}

/** Keeps every reading of this visit, so that two moments can be compared. */
function PrinterSettings({ canRead }: { canRead: boolean }) {
  const { busy, error, run } = useAction();
  const [readings, setReadings] = useState<string[]>([]);
  const [isCopied, setIsCopied] = useState(false);
  const text = readings.join('\n\n');

  const read = async () => {
    const reading = await readPrinter();
    if (!reading) return;
    setIsCopied(false);
    setReadings((before) => [...before, reading]);
  };
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setIsCopied(true);
  };

  return (
    <Section title="Printer settings">
      <p>Asks the printer what it has stored about its tape and sensors. This moves no tape and changes nothing.</p>
      <Problem text={error} />
      <div class="buttons">
        <button type="button" disabled={busy || !canRead} onClick={() => run(read)}>
          {readings.length > 0 ? 'Read the settings again' : 'Read the settings'}
        </button>
        {text && (
          <button type="button" disabled={busy} onClick={() => run(copy)}>
            {isCopied ? 'Copied' : 'Copy the text'}
          </button>
        )}
      </div>
      {text && <pre class="readings overflow-x-auto rounded-md bg-fill px-3 py-2">{text}</pre>}
    </Section>
  );
}

function ThisComputer() {
  const computer = useComputer();
  const { settings, printer, problem, printing, isOnline, isWaitingForTab } = computer;
  const { busy, error, run } = useAction();
  const [test, setTest] = useState<Result>();
  const isPrinting = printing !== null;
  const disconnected = settings.takesJobs && !isOnline;

  if (!settings.hasPrinter) {
    return (
      <Section title="This computer">
        <p>Connect the label printer to this computer with a USB cable and turn it on. Then choose it in Chrome's list.</p>
        <Problem text={error} />
        <button type="button" class="primary wide" disabled={busy} onClick={() => run(connectPrinter)}>
          Connect the printer
        </button>
      </Section>
    );
  }

  return (
    <Section title="This computer">
      <Problem text={error} />
      <div role="status" class="computer-status my-3 wrap-anywhere">
        {isWaitingForTab ? (
          <p>Another tab of this browser has the printer. This tab takes over when that one is closed.</p>
        ) : (
          <>
            <b>
              <PrinterIcon class="mr-2" state={disconnected ? 'offline' : problem || !printer ? 'attention' : 'ready'} />
              {printer ?? 'No printer'}
            </b>
            {isPrinting ? <p>Printing {printing}</p> : problem && <p>{problem}.</p>}
            {disconnected && <p>No connection to the server. Trying again.</p>}
            {settings.takesJobs && isOnline && <span class="unseen">Connected for other devices.</span>}
          </>
        )}
      </div>

      {problem === PAUSED && !isPrinting && (
        <>
          <button type="button" class="primary wide" disabled={busy} onClick={() => run(async () => continuePrinter())}>
            Continue
          </button>
          <p>
            <small>
              Ends the pause without the button on the printer. If a label from the printer's own keyboard was stopped, it
              may go on.
            </small>
          </p>
        </>
      )}

      {!isWaitingForTab && (
        <>
          <Field label="Name of this computer">
            <input
              type="text"
              maxLength={60}
              value={settings.name}
              disabled={settings.takesJobs}
              onChange={(event) => renameComputer(event.currentTarget.value.trim() || settings.name)}
            />
          </Field>
          <button
            type="button"
            class={`wide ${settings.takesJobs ? '' : 'primary'}`}
            disabled={isPrinting}
            onClick={() => takeJobs(!settings.takesJobs)}
          >
            {settings.takesJobs ? 'Stop printing for other devices' : 'Print what other devices send'}
          </button>
          <div class="buttons">
            <button
              type="button"
              disabled={busy || isPrinting || problem !== null}
              onClick={() => run(async () => setTest(await printTestLabel()))}
            >
              Print a test label (30 mm)
            </button>
            <button type="button" disabled={isPrinting} onClick={() => run(connectPrinter)}>
              Choose another printer
            </button>
            <button type="button" disabled={isPrinting} onClick={() => run(forgetPrinter)}>
              Disconnect
            </button>
          </div>
          {test && !busy && <Notice tone={test.outcome === 'printed' ? 'good' : 'warn'}>{describeTest(test)}</Notice>}
        </>
      )}
      <p>
        <small>Keep this page open, in any tab. A sleeping computer does not print.</small>
      </p>
    </Section>
  );
}

export function PrinterPage() {
  useTitle('Label printer');
  const preference = useAction();
  const [saving, setSaving] = useState<ItemLabel>();
  const { overview, error, setOverview, load, moreJobs } = usePrinting(true, undefined, true);
  const sent = useSentLabels(overview);
  const { settings, printer, printing, isWaitingForTab } = useComputer();
  return (
    <main>
      <h1>Label printer</h1>
      {sent.link}
      <Problem text={error} />
      {overview && <Printers overview={overview} reload={load} />}
      {overview && (
        <div inert={preference.busy}>
          <ItemLabelChoice
            label="Default for item labels in this space"
            value={saving ?? overview.defaultItemLabel ?? 'serial'}
            onChange={(value) => preference.run(async () => {
              setSaving(value);
              try {
                await api.setItemLabel(value);
                await load();
              } finally {
                setSaving(undefined);
              }
            })}
          />
          <Problem text={preference.error} />
        </div>
      )}
      {canUsePrinter ? (
        <ThisComputer />
      ) : (
        <p class="empty">
          This browser cannot use a USB printer. To print here, open this page in Chrome on the computer with the label
          printer.
        </p>
      )}
      {settings.hasPrinter && !isWaitingForTab && <BlankTape />}
      {settings.hasPrinter && !isWaitingForTab && <PrinterSettings canRead={printer !== null && printing === null} />}
      <p>
        <a href="/labels">Choose labels to print</a>
      </p>
      <div ref={sent.section} tabIndex={-1}>
        {overview && <Jobs overview={overview} onChange={setOverview} moreJobs={moreJobs} />}
      </div>
    </main>
  );
}
