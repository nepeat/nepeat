import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { MAX_PHOTOS, type PhotoService, type Suggestion } from '../shared/suggestions.js';
import { ClaudeError, type Claude, type ClaudeFailure } from './claude.js';
import { fail, type AppEnv } from './context.js';
import { stripJpeg } from './jpeg.js';
import type { Metrics } from './metrics.js';

const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const LONGEST_SIDE = 2576;
const HOUR = 60 * 60 * 1000;
export const CALLS_PER_HOUR = 60;

const ANSWERS: Record<ClaudeFailure, [ContentfulStatusCode, string]> = {
  busy: [503, 'The AI service is busy. Try again in a minute.'],
  cancelled: [408, 'The request was cancelled.'],
  refused: [422, 'The AI service would not describe this photo.'],
  rejected: [502, 'The AI service could not handle this photo.'],
  sign_in: [503, 'Filling in from a photo is not available right now. Fill in the fields by hand.'],
  timeout: [504, 'The AI service took too long. Try again.'],
  unreachable: [502, 'The AI service could not be reached.'],
  unusable: [502, 'The AI service gave an answer that makes no sense. Try again.'],
};

async function readPhotos(c: Context): Promise<Buffer[]> {
  const form = await c.req.formData().catch(() => {
    throw fail(400, 'The photos could not be read');
  });
  const files = form.getAll('photo').filter((entry) => entry instanceof File);
  if (files.length === 0) throw fail(400, 'Choose a photo first');
  if (files.length > MAX_PHOTOS) throw fail(400, `Choose at most ${MAX_PHOTOS} photos`);

  const photos: Buffer[] = [];
  for (const file of files) {
    if (file.size > MAX_PHOTO_BYTES) throw fail(413, 'That photo is too large');
    const photo = stripJpeg(await file.bytes());
    if (!photo) throw fail(415, 'That photo is not a JPEG');
    if (Math.max(photo.width, photo.height) > LONGEST_SIDE) throw fail(413, 'That photo is too large');
    photos.push(photo.bytes);
  }
  return photos;
}

function limitCalls() {
  const recent = new Map<number, number[]>();
  const waiting = new Set<number>();
  return async <T>(userId: number, work: () => Promise<T>): Promise<T> => {
    const now = Date.now();
    const calls = (recent.get(userId) ?? []).filter((at) => at > now - HOUR);
    if (waiting.has(userId)) throw fail(429, 'Your last photo is still being read');
    if (calls.length >= CALLS_PER_HOUR) throw fail(429, `Photos can be read ${CALLS_PER_HOUR} times an hour. Try again later.`);
    recent.set(userId, [...calls, now]);
    waiting.add(userId);
    try {
      return await work();
    } finally {
      waiting.delete(userId);
    }
  };
}

export function suggestionRoutes(claude: Claude | null, metrics: Metrics): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.get('/', (c) => c.json<PhotoService>({ host: claude?.host ?? null }));
  if (!claude) return app;

  const limited = limitCalls();
  const tooLarge = () => {
    throw fail(413, 'Those photos are too large');
  };
  app.post('/', bodyLimit({ maxSize: MAX_PHOTOS * MAX_PHOTO_BYTES + 64 * 1024, onError: tooLarge }), (c) =>
    limited(c.get('session').userId, async () => {
      const photos = await readPhotos(c);
      const start = performance.now();
      const done = (result: ClaudeFailure | 'ok') => metrics.aiCalled(result, (performance.now() - start) / 1000);
      try {
        const suggestion = await claude.suggest(photos, c.req.raw.signal);
        done('ok');
        return c.json<Suggestion>(suggestion);
      } catch (error) {
        if (!(error instanceof ClaudeError)) throw error;
        done(error.reason);
        console.error(`reading a photo failed: ${error.reason}: ${error.message}`);
        throw fail(...ANSWERS[error.reason]);
      }
    }),
  );
  return app;
}
