import { z } from 'zod';
import { idInput } from './inputs.js';
import type { Reference } from './types.js';

/** Label lengths in mm that the label printer can be asked for. */
export const LABEL_LENGTHS = [100, 75, 42] as const;
export type LabelLength = (typeof LABEL_LENGTHS)[number];
/** This one has only a QR code and the code. */
export const CODE_ONLY_LENGTH = 42 satisfies LabelLength;

export interface LabelPair {
  bin: Reference;
  consumable: Reference;
}

/** A picture is one bit per dot, across the tape and then along it. A set bit stays white. */
export const DOTS_PER_MM = 8;
export const PICTURE_WIDTH = 400;
export const pictureBytes = (length: number) => (PICTURE_WIDTH / 8) * length * DOTS_PER_MM;

/** A job that waited longer than this prints only after someone confirms it. */
export const FRESH_MILLISECONDS = 10 * 60 * 1000;

export const JOB_STATES = ['waiting', 'printing', 'printed', 'failed', 'unclear', 'cancelled'] as const;
export type JobState = (typeof JOB_STATES)[number];

export interface PrintJob {
  id: number;
  /** Goes up each time someone asks for the label again. */
  attempt: number;
  thing: Reference;
  consumable?: Reference;
  pole?: boolean;
  length: number;
  state: JobState;
  /** Waited too long and needs a confirmation. */
  isOld: boolean;
  problem: string | null;
  sentBy: string;
  createdAt: number;
  computer: string | null;
}

export interface PrintComputer {
  name: string;
  /** Why it cannot print right now, or null when it is ready. */
  problem: string | null;
}

export interface PrintOverview {
  computers: PrintComputer[];
  jobs: PrintJob[];
  moreWaiting?: Pick<PrintJob, 'id' | 'attempt' | 'isOld'>[];
}

const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;

export const sendLabelInput = z
  .object({
    /** Chosen by the sender, so that sending the same request twice makes one job. */
    request: z.uuid(),
    thing: idInput,
    consumable: idInput.optional(),
    pole: z.boolean().optional(),
    length: z.literal(LABEL_LENGTHS),
    picture: z.base64(),
  })
  .refine(({ length, consumable, pole }) => (!consumable && !pole) || length !== CODE_ONLY_LENGTH, {
    message: 'Extra codes need a 75 or 100 mm label',
    path: ['length'],
  })
  .refine(({ consumable, pole }) => !(consumable && pole), {
    message: 'A pole label holds one thing',
    path: ['consumable'],
  })
  .refine(({ length, picture }) => picture.length === base64Length(pictureBytes(length)), {
    message: 'The picture does not have the size of the label',
    path: ['picture'],
  });
export type SendLabelInput = z.input<typeof sendLabelInput>;

export const MAX_ANSWER_JOBS = 500;
const decision = z.object({ id: z.number().int(), attempt: z.number().int(), state: z.enum(JOB_STATES).optional() });

/** What a person decides about jobs. An attempt that is no longer the last one is refused. */
export const answerInput = z.discriminatedUnion('answer', [
  z.object({
    answer: z.enum(['print', 'cancel', 'printed']),
    jobs: z.array(decision).min(1).max(MAX_ANSWER_JOBS),
  }),
  z.object({ answer: z.literal('stop'), requests: z.array(z.uuid()).min(1).max(MAX_ANSWER_JOBS) }),
]);
export type AnswerInput = z.input<typeof answerInput>;

const problem = z.string().max(300).nullable();
const attempt = { job: z.number().int(), attempt: z.number().int() };

/** `returned` means nothing was sent to the printer, so the job can wait again. */
export const OUTCOMES = ['printed', 'failed', 'unclear', 'returned'] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const fromComputer = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    /** Stays the same on this computer. */
    computer: z.uuid(),
    name: z.string().trim().min(1).max(60),
    /** New each time the page is loaded. */
    page: z.uuid(),
    /** Jobs this page has received and not reported yet. */
    holding: z.array(z.object(attempt)).max(20),
    problem,
  }),
  z.object({ type: z.literal('status'), problem }),
  z.object({ type: z.literal('result'), ...attempt, outcome: z.enum(OUTCOMES), problem }),
]);
export type FromComputer = z.output<typeof fromComputer>;

export interface JobForComputer {
  job: number;
  attempt: number;
  code: string;
  length: number;
  picture: string;
}

export type ToComputer =
  | { type: 'ping' }
  | ({ type: 'job' } & JobForComputer)
  | { type: 'saved'; job: number; attempt: number };

export const SOCKET_PATH = '/api/print/socket';
/** Close codes of the WebSocket. */
export const SIGNED_OUT = 4001;
