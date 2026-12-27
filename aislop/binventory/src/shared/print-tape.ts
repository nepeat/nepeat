import type { Outcome } from './printing.js';
import { ASK_STATUS, CANCEL_ALL, readStatus } from './tspl.js';

interface PrinterLink {
  send(data: Uint8Array): Promise<void>;
  ask(question: string): Promise<Uint8Array | null>;
}

const LOOK_EVERY = 250;
const START_WITHIN = 5_000;
const ANSWER_WITHIN = 10_000;
const FINISH_WITHIN = 60_000;

export interface Result {
  outcome: Outcome;
  problem: string | null;
}

/** Undefined when the printer does not answer. */
async function askStatus(link: PrinterLink) {
  const answer = await link.ask(ASK_STATUS);
  // Anything longer is a late answer to another question.
  return answer?.length === 1 ? readStatus(answer[0]!) : undefined;
}

/** Why the printer cannot take a label now, or null when it can. */
export async function findProblem(link: PrinterLink): Promise<string | null> {
  const status = await askStatus(link);
  if (!status) return 'The printer does not answer';
  return status.problem ?? (status.isPrinting ? 'The printer is busy' : null);
}

const unclear = (problem: string): Result => ({ outcome: 'unclear', problem });

/** Sends one label and follows it until the printer says it is done. */
export async function printTape(link: PrinterLink, commands: Uint8Array, pause: (ms: number) => Promise<void>): Promise<Result> {
  const before = await findProblem(link).catch(() => 'The printer was disconnected');
  if (before) return { outcome: 'returned', problem: before };
  try {
    await link.send(commands);
  } catch {
    return unclear('The connection to the printer broke while the label was being sent');
  }

  const sentAt = Date.now();
  let answeredAt = sentAt;
  let hasStarted = false;
  for (;;) {
    await pause(LOOK_EVERY);
    const status = await askStatus(link).catch(() => null);
    const now = Date.now();
    if (status === null) return unclear('The printer was disconnected while it was printing');
    if (status) {
      answeredAt = now;
      if (status.problem) {
        await link.send(new TextEncoder().encode(CANCEL_ALL)).catch(() => undefined);
        return { outcome: 'failed', problem: `${status.problem}. The label may be incomplete.` };
      }
      if (hasStarted && !status.isPrinting) return { outcome: 'printed', problem: null };
      hasStarted ||= status.isPrinting;
    }
    if (now - answeredAt > ANSWER_WITHIN) return unclear('The printer stopped answering while it was printing');
    if (!hasStarted && now - sentAt > START_WITHIN) return unclear('The printer took the label but did not start printing');
    if (now - sentAt > FINISH_WITHIN) return unclear('The printer did not finish within a minute');
  }
}
