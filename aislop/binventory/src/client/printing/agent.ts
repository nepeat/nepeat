import type { FromComputer, ToComputer } from '../../shared/printing.js';
import { SIGNED_OUT } from '../../shared/printing.js';
import { CONTINUE, labelCommands, testCommands } from '../../shared/tspl.js';
import type { PrinterLink } from './link.js';
import { findProblem, printLabel, type Result } from './print.js';
import { askFeedLimit, readPrinter, setFeedLimit } from './settings.js';

const LOOK_EVERY = 2_000;
/** The server sends something every 20 seconds. */
const SILENT_FOR = 50_000;
const SLOWEST_RETRY = 15_000;
/** A printer that was just turned on may not answer the first time. */
const FEED_QUESTIONS = 3;

export interface AgentState {
  printer: string | null;
  /** Why the printer cannot print right now, or null when it is ready. */
  problem: string | null;
  /** What is being printed. */
  printing: string | null;
  isOnline: boolean;
  /** How many dots the printer feeds at most to look for a gap. Null when it does not tell, undefined until it was asked. */
  feedLimit?: number | null;
  /** The printer had another limit than `AgentOptions.feedLimit` when it was connected. */
  hasForgottenLimit?: boolean;
}

export interface AgentOptions {
  computer: string;
  name: () => string;
  address: string;
  openPrinter: () => Promise<PrinterLink | null>;
  /** The limit that a person chose for the printer, or null to leave it alone. */
  feedLimit: () => number | null;
  onChange: (state: AgentState) => void;
  /** The server refused the connection, perhaps because the person has signed out. */
  onRefused: () => void;
}

interface Work {
  label: string;
  commands: Uint8Array;
  report: (result: Result) => void;
}

type ResultMessage = Extract<FromComputer, { type: 'result' }>;

const keyOf = ({ job, attempt }: { job: number; attempt: number }) => `${job}/${attempt}`;
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (character) => character.charCodeAt(0));

/** Keeps the printer open and prints the jobs that the server hands to this computer, one at a time. */
export function startAgent(options: AgentOptions) {
  const page = crypto.randomUUID();
  let state: AgentState = { printer: null, problem: 'Looking for the printer', printing: null, isOnline: false };
  let printer: PrinterLink | null = null;
  let work: Work | null = null;
  /** Something else to say to the printer, between two labels. */
  let talk: (() => Promise<void>) | null = null;
  let received: { job: number; attempt: number } | null = null;
  /** Results the server has not confirmed. */
  const unsaved = new Map<string, ResultMessage>();

  let isWanted = false;
  let isStopped = false;
  let socket: WebSocket | null = null;
  let retryIn = 500;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wake = () => {};

  const change = (part: Partial<AgentState>) => {
    state = { ...state, ...part };
    options.onChange(state);
  };
  const send = (message: FromComputer) => {
    if (state.isOnline) socket?.send(JSON.stringify(message));
  };
  const sendStatus = () => send({ type: 'status', problem: state.problem });

  const receive = (message: ToComputer) => {
    if (message.type === 'ping') {
      sendStatus();
      wake();
    } else if (message.type === 'saved') {
      unsaved.delete(keyOf(message));
    } else {
      const { job, attempt, code, length, picture } = message;
      const isKnown = unsaved.has(keyOf(message)) || (received && keyOf(received) === keyOf(message));
      if (isKnown) return;
      const report = (result: Result) => {
        const saved: ResultMessage = { type: 'result', job, attempt, ...result };
        received = null;
        unsaved.set(keyOf(saved), saved);
        send(saved);
      };
      if (work) return report({ outcome: 'returned', problem: 'The printer is busy' });
      received = { job, attempt };
      work = { label: code, commands: labelCommands(length, fromBase64(picture)), report };
      wake();
    }
  };

  const connect = () => {
    if (!isWanted || socket) return;
    clearTimeout(timer);
    const opened = new WebSocket(options.address);
    socket = opened;
    let wasOpen = false;

    const lose = (code?: number) => {
      if (socket !== opened) return;
      clearTimeout(timer);
      socket = null;
      opened.close();
      change({ isOnline: false });
      if (!isWanted) return;
      if (!work && (!wasOpen || code === SIGNED_OUT)) options.onRefused();
      timer = setTimeout(connect, retryIn * (0.75 + Math.random() / 2));
      retryIn = Math.min(retryIn * 2, SLOWEST_RETRY);
    };
    const expectMore = () => {
      clearTimeout(timer);
      timer = setTimeout(lose, SILENT_FOR);
    };

    opened.onopen = () => {
      if (socket !== opened) return;
      wasOpen = true;
      retryIn = 500;
      expectMore();
      change({ isOnline: true });
      const holding = [...unsaved.values(), ...(received ? [received] : [])].map(({ job, attempt }) => ({ job, attempt }));
      send({ type: 'hello', computer: options.computer, name: options.name(), page, holding, problem: state.problem });
      for (const result of unsaved.values()) send(result);
      if (holding.length > 0) sendStatus();
    };
    opened.onmessage = ({ data }) => {
      if (socket !== opened) return;
      expectMore();
      receive(JSON.parse(String(data)) as ToComputer);
    };
    opened.onclose = ({ code }) => lose(code);
  };

  const connectNow = () => {
    retryIn = 500;
    connect();
  };
  addEventListener('online', connectNow);

  let feedQuestions = 0;
  /** Once for every connection, because the printer may forget its limit when it is turned off. */
  const checkFeedLimit = async (open: PrinterLink) => {
    let feedLimit = await askFeedLimit(open);
    if (feedLimit === null && ++feedQuestions < FEED_QUESTIONS) return;
    feedQuestions = 0;
    const chosen = options.feedLimit();
    const hasForgottenLimit = chosen !== null && feedLimit !== null && feedLimit !== chosen;
    if (hasForgottenLimit) feedLimit = await setFeedLimit(open, chosen);
    change({ feedLimit, hasForgottenLimit });
  };

  const look = async () => {
    let problem: string | null;
    try {
      printer ??= await options.openPrinter();
      problem = printer ? await findProblem(printer) : 'The printer is not connected';
    } catch (error) {
      await printer?.close().catch(() => undefined);
      printer = null;
      problem = error instanceof Error ? error.message : String(error);
    }
    const isNew = problem !== state.problem || (printer?.name ?? null) !== state.printer;
    if (isNew) change({ printer: printer?.name ?? null, problem, ...(printer ? {} : { feedLimit: undefined }) });
    // If this fails, the next look finds out why.
    if (printer && problem === null && state.feedLimit === undefined) await checkFeedLimit(printer).catch(() => undefined);
    return isNew;
  };

  const talkWith = <T>(say: (printer: PrinterLink) => Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      if (talk || work || isStopped) return reject(new Error('The printer is busy'));
      talk = async () => {
        if (printer) await say(printer).then(resolve, reject);
        else reject(new Error('The printer is not connected'));
      };
      wake();
    });

  const run = async () => {
    let mustTell = false;
    while (!isStopped) {
      await talk?.();
      talk = null;
      if (work) {
        const { label, commands, report } = work;
        change({ printing: label });
        const result: Result = printer
          ? await printLabel(printer, commands)
          : { outcome: 'returned', problem: 'The printer is not connected' };
        work = null;
        change({ printing: null });
        report(result);
        // The server waits for this after a job came back.
        mustTell = result.outcome !== 'printed';
        if (!mustTell) continue;
      }
      if ((await look()) || mustTell) sendStatus();
      mustTell = false;
      if (work || talk || isStopped) continue;
      await new Promise<void>((resolve) => {
        const waiting = setTimeout(resolve, LOOK_EVERY);
        wake = () => {
          clearTimeout(waiting);
          resolve();
        };
      });
    }
    await talk?.();
    work?.report({ outcome: 'returned', problem: 'Printing was turned off' });
    await printer?.close().catch(() => undefined);
  };
  const finished = run();

  return {
    /** Starts or stops taking the jobs that other devices send. */
    takeJobs(wanted: boolean) {
      isWanted = wanted;
      if (wanted) return connectNow();
      clearTimeout(timer);
      const open = socket;
      socket = null;
      open?.close();
      change({ isOnline: false });
    },
    /** Prints a short label that is not a job. */
    test: () =>
      new Promise<Result>((resolve) => {
        if (work) return resolve({ outcome: 'returned', problem: 'The printer is busy' });
        work = { label: 'a test label', commands: testCommands(), report: resolve };
        wake();
      }),
    readPrinter: () => talkWith(readPrinter),
    /** Ends a pause of the printer. */
    continue: () => talkWith((open) => open.send(new TextEncoder().encode(CONTINUE))),
    /** `keep` gets the old limit before anything changes. */
    setFeedLimit: (dots: number, keep: (before: number) => void) =>
      talkWith(async (open) => {
        const problem = await findProblem(open);
        if (problem) throw new Error(`${problem}. Nothing was changed`);
        const before = await askFeedLimit(open);
        if (before === null) throw new Error('The printer does not tell its limit. Nothing was changed');
        keep(before);
        const after = await setFeedLimit(open, dots);
        change({ feedLimit: after, hasForgottenLimit: false });
        return { before, after };
      }),
    look: () => wake(),
    /** Finishes the label that is being printed first. */
    async stop() {
      isStopped = true;
      wake();
      await finished;
      this.takeJobs(false);
      removeEventListener('online', connectNow);
    },
  };
}

export type Agent = ReturnType<typeof startAgent>;
