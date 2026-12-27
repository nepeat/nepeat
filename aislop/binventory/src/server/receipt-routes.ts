import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { matchesFileType, WRONG_FILE_TYPE } from '../shared/file-types.js';
import type { OrderDraft } from '../shared/orders.js';
import { ClaudeError, type Claude, type ClaudeFailure } from './claude.js';
import { fail, type AppEnv } from './context.js';
import { stripJpeg } from './jpeg.js';
import { ANSWERS as PHOTO_ANSWERS } from './label-routes.js';
import { limitCalls, limitReaderUploads } from './limit-calls.js';
import type { Metrics } from './metrics.js';
import { listProducts, listVendors } from './products.js';
import { readReceipt, type Receipt } from './receipt-reader.js';
import type { Database } from './storage.js';

const MAX_PDF_BYTES = 15 * 1024 * 1024;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const LONGEST_SIDE = 2576;
export const RECEIPTS_PER_HOUR = 30;

const ANSWERS: typeof PHOTO_ANSWERS = {
  ...PHOTO_ANSWERS,
  refused: [422, 'The AI service would not read this receipt.'],
  rejected: [502, 'The AI service could not open this file. A PDF with a password has to be saved without it first.'],
  sign_in: [503, 'Reading receipts is not available right now. Fill in the fields by hand.'],
};

async function readFile(form: FormData): Promise<Receipt> {
  const [file, ...more] = form.getAll('file');
  if (!(file instanceof File) || more.length > 0) throw fail(400, 'Choose one PDF or photo');
  const bytes = Buffer.from(await file.arrayBuffer());
  const pdf = matchesFileType('application/pdf', bytes);
  if (file.type !== 'application/octet-stream' && file.type !== (pdf ? 'application/pdf' : 'image/jpeg')) throw fail(415, WRONG_FILE_TYPE);
  if (pdf) {
    if (bytes.length > MAX_PDF_BYTES) throw fail(413, 'A PDF can be at most 15 MB');
    return { type: 'application/pdf', bytes };
  }
  const photo = stripJpeg(bytes);
  if (!photo) throw fail(415, WRONG_FILE_TYPE);
  if (photo.bytes.length > MAX_PHOTO_BYTES || Math.max(photo.width, photo.height) > LONGEST_SIDE) {
    throw fail(413, 'That photo is too large');
  }
  return { type: 'image/jpeg', bytes: photo.bytes };
}

interface ReceiptOptions {
  db: Database;
  claude: Claude | null;
  metrics: Metrics;
}

/** Reads a receipt and saves nothing. The errors and the log never quote it, because it has addresses on it. */
export function receiptRoutes({ db, claude, metrics }: ReceiptOptions): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const limited = limitCalls({
    perHour: RECEIPTS_PER_HOUR,
    busy: 'Your last receipt is still being read',
    tooMany: `Receipts can be read ${RECEIPTS_PER_HOUR} times an hour. Try again later, or fill in the fields by hand.`,
  });
  const tooLarge = () => {
    throw fail(413, 'That file is too large');
  };
  app.post('/', limitReaderUploads, bodyLimit({ maxSize: MAX_PDF_BYTES + 1024 * 1024, onError: tooLarge }), async (c) => {
    if (!claude) throw fail(404, 'Claude is not set up');
    const form = await c.req.formData().catch(() => {
      throw fail(400, 'The file could not be read');
    });
    const receipt = await readFile(form);
    const [products, vendors] = await Promise.all([listProducts(db), listVendors(db)]);
    const draft = await limited(c.get('session').userId, async () => {
      const start = performance.now();
      const done = (result: ClaudeFailure | 'ok') => metrics.aiCalled(result, (performance.now() - start) / 1000);
      try {
        const draft = await readReceipt(claude, receipt, { products, vendors }, c.req.raw.signal);
        done('ok');
        return draft;
      } catch (error) {
        if (!(error instanceof ClaudeError)) throw error;
        done(error.reason);
        console.error(`reading a receipt failed: ${error.reason}: ${error.message}`);
        throw fail(...ANSWERS[error.reason]);
      }
    });
    return c.json<OrderDraft>(draft);
  });
  return app;
}
