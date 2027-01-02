import { randomUUID } from 'node:crypto';
import { upgradeWebSocket } from '@hono/node-server';
import { Hono } from 'hono';
import type { WSContext } from 'hono/ws';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { nameInput, shelvesInput, splitInput, thingInput } from '../shared/inputs.js';
import { MAX_NAME } from '../shared/names.js';
import { LABEL_LENGTHS, printerAddress, SMALL_LENGTH, STICKER_CODE } from '../shared/printers.js';
import {
  answerInput,
  customBatch,
  printBatch,
  fromComputer,
  itemLabel,
  labelSerial,
  sendLabelInput,
  SIGNED_OUT,
  type FromComputer,
  type ToComputer,
} from '../shared/printing.js';
import { actorFor, changeOnce, inTransaction, listLimit, readBody, type Actor, type AppEnv } from './context.js';
import { inHousehold, requireHousehold, roleIn } from './households.js';
import { drawingFont, drawPicture } from './label-canvas.js';
import { prepareBatch } from './label-batch.js';
import {
  answerJobs,
  goodbye,
  labelPairs,
  printedLabels,
  readPrinting,
  reportStatus,
  saveResult,
  sendLabel,
  setItemLabel,
  takeJob,
  welcome,
  type Connection,
} from './printing.js';
import { isActive } from './sessions.js';
import { printerRoutes } from './printers.js';
import { PING_EVERY, POLICY_VIOLATION, SERVER_ERROR, SILENT_FOR } from './sockets.js';
import type { Database, FileStore } from './storage.js';

/** Jobs that arrive through another server are found this often. */
const LOOK_EVERY = 1000;
const REPLACED = 4002;

const printerCode = z.string().refine((text) => STICKER_CODE.test(text) || printerAddress(text) === text);
const thingCode = z.string().regex(/^(bin|loc|itm)-[a-z0-9]{6,7}$/i);
/** Pages from before 2026-12-29 ask only for a Small label and leave out what else can be on one. */
const pictureInput = z.strictObject({
  code: z.union([thingCode, printerCode]),
  printerCode: printerCode.optional(),
  labelSerial,
  name: z.string().max(2 * MAX_NAME + 1),
  assetTag: z.string().max(MAX_NAME).default(''),
  consumable: z.strictObject({ code: thingCode, name: nameInput }).optional(),
  slotMap: z.strictObject({
    split: splitInput.shape.split.unwrap(), position: nameInput, bin: nameInput, name: nameInput,
  }).optional(),
  shelfMap: z.strictObject({
    levels: shelvesInput.shape.tiers, level: z.union([z.literal(0), shelvesInput.shape.tiers]),
    look: shelvesInput.shape.look, doors: shelvesInput.shape.doors.unwrap(),
  }).refine(({ levels, level, doors }) => level <= levels && doors.every(({ from, to }) => from <= to && to <= levels)).optional(),
  drawerMap: z.strictObject({
    rows: thingInput.shape.organizer.unwrap(), position: thingInput.shape.drawer.unwrap(),
  }).optional(),
  length: z.literal(LABEL_LENGTHS).default(SMALL_LENGTH),
  pole: z.boolean().default(false),
  dpi: z.literal([203, 300]).optional(),
});

export function printRoutes(db: Database, publicUrl: string, files: FileStore) {
  const offers = new Map<() => void, number>();
  const offerJobs = (home?: number) => offers.forEach((household, offer) => {
    if (home === undefined || household === home) offer();
  });
  let looking: NodeJS.Timeout | undefined;

  const serveComputer = (household: number, session: string, person: number) => {
    const isAllowed = async () => await isActive(db, session) && await roleIn(db, household, person) !== 'member';
    let connection: Connection | undefined;
    let isReady = false;
    let isOffering = false;
    let heardAt = Date.now();
    let pinging: NodeJS.Timeout;
    let last: Promise<unknown> = Promise.resolve();
    let stopListening = () => {};

    const isOpen = (socket: WSContext) => socket.readyState === WebSocket.OPEN;
    const send = (socket: WSContext, message: ToComputer) => socket.send(JSON.stringify(message));
    const inTurn = (socket: WSContext, work: () => Promise<void>) => {
      last = last.then(() => inHousehold(household, work)).catch((error: unknown) => {
        console.error('A printing computer was disconnected:', error instanceof Error ? error.constructor.name : 'unknown error');
        isReady = false;
        socket.close(SERVER_ERROR);
      });
    };

    const offerTo = (socket: WSContext) => () => {
      if (!isReady || isOffering) return;
      isOffering = true;
      inTurn(socket, async () => {
        try {
          if (!isReady || !connection || !isOpen(socket)) return;
          const job = await takeJob(db, connection);
          if (!job) return;
          isReady = false;
          if (await isAllowed() && isOpen(socket)) return send(socket, { type: 'job', ...job });
          const { job: id, attempt } = job;
          await saveResult(db, connection, { type: 'result', job: id, attempt, outcome: 'returned', problem: null });
          if (isOpen(socket)) socket.close(SIGNED_OUT);
        } finally {
          isOffering = false;
        }
      });
    };
    let offer = () => {};

    const receive = async (socket: WSContext, message: FromComputer) => {
      if (!(await isAllowed())) return socket.close(SIGNED_OUT);
      if (message.type === 'hello') {
        connection = await welcome(db, randomUUID(), message);
        isReady = message.problem === null && message.holding.length === 0;
      } else if (!connection) {
        return socket.close(POLICY_VIOLATION);
      } else if (message.type === 'status') {
        if (!(await reportStatus(db, connection, message.problem))) return socket.close(REPLACED);
        isReady = message.problem === null;
      } else {
        if (!(await saveResult(db, connection, message))) return socket.close(REPLACED);
        send(socket, { type: 'saved', job: message.job, attempt: message.attempt });
        isReady = message.outcome === 'printed';
      }
      offer();
    };

    return {
      onOpen(_: Event, socket: WSContext) {
        stopListening = inHousehold(household, () => db.listen(() => inTurn(socket, async () => {
          if (!(await isAllowed())) socket.close(SIGNED_OUT);
        })));
        offer = offerTo(socket);
        offers.set(offer, household);
        looking ??= setInterval(offerJobs, LOOK_EVERY);
        pinging = setInterval(() => {
          if (Date.now() - heardAt > SILENT_FOR) (socket.raw as { terminate(): void }).terminate();
          else send(socket, { type: 'ping' });
        }, PING_EVERY);
      },
      onMessage({ data }: MessageEvent, socket: WSContext) {
        heardAt = Date.now();
        inTurn(socket, async () => {
          const message = fromComputer.safeParse(JSON.parse(String(data)));
          if (message.success) await receive(socket, message.data);
          else socket.close(POLICY_VIOLATION);
        });
      },
      onClose() {
        stopListening();
        clearInterval(pinging);
        offers.delete(offer);
        if (offers.size === 0) {
          clearInterval(looking);
          looking = undefined;
        }
        isReady = false;
        last = last.then(() => connection && inHousehold(household, () => goodbye(db, connection!))).catch(() => undefined);
      },
    };
  };

  const app = new Hono<AppEnv>();
  app.get('/', async (c) => c.json(await readPrinting(db, c.get('session').userId, listLimit(c))));
  app.get('/pairs', async (c) => c.json(await labelPairs(db)));
  app.get('/recent', async (c) => c.json(await printedLabels(db, Date.now())));
  app.put('/item-label', async (c) => {
    const { value } = await readBody(c, z.strictObject({ value: itemLabel }));
    await changeOnce(actorFor(c, db), ['item-label', value], ({ db }) => setItemLabel(db, value));
    return c.body(null, 204);
  });
  app.post('/fold', async (c) => {
    const input = await readBody(c, z.union([pictureInput, customBatch]));
    if ('custom' in input) {
      const batch = await prepareBatch(actorFor(c, db), await drawingFont(files), publicUrl, input);
      return c.json({ png: batch.images()[0], digest: batch.digest });
    }
    const { length, pole, dpi, consumable, ...label } = input;
    const { canvas, isIncomplete } = await drawPicture(
      await drawingFont(files), { ...label, consumable: consumable && { ...consumable, id: consumable.code } }, publicUrl, { length, pole, dpi },
    );
    // A browser has more fonts, for what is not Japanese or Chinese. The Small label is only drawn here.
    if (isIncomplete && (dpi || length !== SMALL_LENGTH)) return c.json({ png: null });
    return c.json({ png: canvas.toBuffer('image/png').toString('base64') });
  });
  app.get('/socket', upgradeWebSocket((c) => {
    const { id, userId } = c.get('session') as AppEnv['Variables']['session'];
    return serveComputer(requireHousehold(), id, userId);
  }));

  const actor = (userId: number): Actor => ({ db, userId, now: Date.now() });
  app.post('/batch', async (c) => {
    const input = await readBody(c, printBatch);
    const font = await drawingFont(files);
    const jobs = await changeOnce(actorFor(c, db), ['print', input], async (current) => {
      const batch = await prepareBatch({ ...current, db: inTransaction(db, current.db) }, font, publicUrl, input);
      return batch.queue('digest' in input ? input.digest : undefined);
    });
    offerJobs(requireHousehold());
    return c.json(jobs, 201);
  });
  app.post('/jobs', async (c) => {
    const sent = await sendLabel(actor(c.get('session').userId), await readBody(c, sendLabelInput));
    offerJobs(requireHousehold());
    return c.json(sent, 201);
  });
  app.post('/answers', async (c) => {
    await answerJobs(actor(c.get('session').userId), await readBody(c, answerInput), files, publicUrl);
    offerJobs(requireHousehold());
    return c.json(await readPrinting(db, c.get('session').userId));
  });
  app.route('/', printerRoutes(db));
  return app;
}
