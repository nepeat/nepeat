import { z } from 'zod';
import { idInput } from './inputs.js';
import { BIG_LENGTH, LABEL_LENGTHS, pictureBytes, SMALL_LENGTH, STICKER_CODE, TAPE_LENGTHS, type PrinterTarget, type PrintDaemon } from './printers.js';
import type { Reference } from './types.js';

/** Label lengths in mm that the label printer can be asked for. */
export { LABEL_LENGTHS, DOTS_PER_MM, PICTURE_WIDTH, pictureBytes } from './printers.js';
export type LabelLength = (typeof LABEL_LENGTHS)[number];
export const itemLabel = z.enum(['serial', 'id']);
export type ItemLabel = z.output<typeof itemLabel>;
export const labelSerial = z.string().trim().min(1).max(200).optional();
export const savedLabelLength = (length: number): LabelLength =>
  length === SMALL_LENGTH || length === 42 ? SMALL_LENGTH : BIG_LENGTH;

export const customLabel = z.strictObject({
  heading: z.string().trim().min(1).max(80, 'Heading is too long').regex(/^[^\r\n]+$/),
  text: z.string().trim().min(1).max(500, 'Text is too long'),
  qr: z.string().trim().min(1).max(500, 'QR code is too long').optional(),
});
export type CustomLabel = z.output<typeof customLabel>;
export const customBatch = z.strictObject({
  custom: customLabel, length: z.literal(LABEL_LENGTHS), printerId: z.int().positive(), copies: z.int().min(1).max(20),
});
export const reprintIds = z.array(z.int().positive()).min(1).max(20);
export const printBatch = z.union([
  customBatch.extend({ digest: z.string().length(64) }),
  z.strictObject({ reprint: reprintIds, printerId: z.int().positive() }),
]);
export type PrintBatch = z.output<typeof printBatch>;
export type CustomBatch = z.output<typeof customBatch>;

export interface PrintedLabel {
  id: number;
  printedAt: number;
  length: number;
  printerId: number;
  removed: boolean;
  thing: Reference | null;
  consumable: Reference | null;
  stickerId: number | null;
  stickerName: string | null;
  pole: boolean;
  serial: boolean;
  custom: CustomLabel | null;
}

export interface LabelPair {
  bin: Reference;
  consumable: Reference;
}

/** A job that waited longer than this prints only after someone confirms it. */
export const FRESH_MILLISECONDS = 10 * 60 * 1000;

export const JOB_STATES = ['waiting', 'printing', 'printed', 'failed', 'unclear', 'cancelled'] as const;
export type JobState = (typeof JOB_STATES)[number];

export interface PrintJob {
  id: number;
  custom?: CustomLabel;
  labelSerial?: string;
  printerId: number;
  stickerId?: number;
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
  /** Somebody else sent it, and this person cannot decide about it. */
  locked?: true;
  createdAt: number;
  computer: string | null;
}

export interface PrintComputer {
  name: string;
  /** Why it cannot print right now, or null when it is ready. */
  problem: string | null;
}

export const SILENT_TAB = 'The printer tab is not responding';

export interface PrintOverview {
  defaultItemLabel?: ItemLabel;
  printers: PrinterTarget[];
  daemons: PrintDaemon[];
  lastPrinterId: number;
  isAdmin: boolean;
  computers: PrintComputer[];
  jobs: PrintJob[];
  jobTotal?: number;
  moreWaiting?: Pick<PrintJob, 'id' | 'attempt' | 'isOld'>[];
}

const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;

export const sendLabelInput = z
  .object({
    /** Chosen by the sender, so that sending the same request twice makes one job. */
    request: z.uuid(),
    thing: z.union([idInput, z.string().regex(STICKER_CODE)]),
    stickerCode: z.string().max(19).optional(),
    labelSerial,
    printerId: z.int().positive().optional(),
    consumable: idInput.optional(),
    pole: z.boolean().optional(),
    length: z.literal([...TAPE_LENGTHS, 25]),
    picture: z.base64(),
  })
  .refine(({ length, consumable, pole, thing }) => (!consumable && !pole) || (length >= 75 && !STICKER_CODE.test(thing)), {
    message: 'Pole and shared labels are Big only',
    path: ['length'],
  })
  .refine(({ consumable, pole }) => !(consumable && pole), {
    message: 'A pole label holds one thing',
    path: ['consumable'],
  })
  .refine(({ length, picture }) => length === 25 || picture.length === base64Length(pictureBytes(length)), {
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
    printerId: z.int().positive().optional(),
    length: z.literal([...TAPE_LENGTHS, 25]).optional(),
    picture: z.base64().optional(),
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
