import { Hono } from 'hono';
import { confirmedInput, readSample, scriptInput, trialInput, type ScriptProposal } from '../shared/scripts.js';
import { ClaudeError, type Claude } from './claude.js';
import { fail, readBody, type AppEnv } from './context.js';
import { requireHousehold } from './households.js';
import { labelReaders } from './label-readers.js';
import { limitCalls } from './limit-calls.js';
import type { Metrics } from './metrics.js';
import { MAX_TRIALS, type ScriptRunner } from './script-runner.js';
import { wouldHelp, writeScript, type Ask } from './script-writer.js';
import { createScript, getScript, listScripts, removeScript, tryScript, updateScript } from './scripts.js';
import type { Database } from './storage.js';

export const SCRIPTS_PER_HOUR = 20;

interface ScriptOptions {
  db: Database;
  runner: ScriptRunner;
  claude: Claude | null;
  metrics: Metrics;
}

export function scriptRoutes({ db, runner, claude, metrics }: ScriptOptions): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.get('/', async (c) => c.json(await listScripts(db)));
  app.post('/', async (c) => c.json(await createScript(db, await readBody(c, scriptInput)), 201));
  const trials = new Map<number, Set<number>>();
  app.post('/try', async (c) => {
    const { source, sample } = await readBody(c, trialInput);
    const { userId } = c.get('session');
    const household = requireHousehold();
    const active = trials.get(household) ?? new Set<number>();
    if (active.has(userId)) throw fail(429, 'You’re already trying a script. Wait for it to finish, then try again.');
    if (active.size >= MAX_TRIALS) throw fail(503, 'Other people are trying scripts. Try again in a moment.');
    active.add(userId);
    trials.set(household, active);
    try {
      return c.json(await tryScript(runner, source, readSample(sample)));
    } finally {
      active.delete(userId);
      if (!active.size) trials.delete(household);
    }
  });

  /** Says whether a script would save asking Claude about the next label like this one. */
  app.post('/offer', async (c) => {
    const { codes, values } = await readBody(c, confirmedInput);
    return c.json({ isUseful: claude !== null && (await wouldHelp(await labelReaders(db, runner), codes, values)) });
  });

  const limited = limitCalls({
    perHour: SCRIPTS_PER_HOUR,
    busy: 'Your last script is still being written',
    tooMany: `Claude can write ${SCRIPTS_PER_HOUR} scripts an hour. Try again later, or write it yourself.`,
  });
  app.post('/write', async (c) => {
    if (!claude) throw fail(404, 'Claude is not set up');
    const { codes, values } = await readBody(c, confirmedInput);
    const ask: Ask = async (task) => {
      const start = performance.now();
      const done = (result: Parameters<Metrics['aiCalled']>[0]) => metrics.aiCalled(result, (performance.now() - start) / 1000);
      try {
        const answer = await claude.ask(task, c.req.raw.signal);
        done('ok');
        return answer;
      } catch (error) {
        if (!(error instanceof ClaudeError)) throw error;
        done(error.reason);
        console.error(`writing a script failed: ${error.reason}: ${error.message}`);
        throw fail(502, 'Claude could not write a script right now. Try again later.');
      }
    };
    const proposal = await limited(c.get('session').userId, () => writeScript(ask, runner, codes, values));
    return c.json<{ proposal: ScriptProposal | null }>({ proposal });
  });

  app.get('/:id{[0-9]{1,9}}', async (c) => c.json(await getScript(db, Number(c.req.param('id')))));
  const edit = scriptInput.extend({ before: scriptInput.optional() });
  app.put('/:id{[0-9]{1,9}}', async (c) => {
    const input = await readBody(c, edit);
    return c.json(await updateScript(db, Number(c.req.param('id')), input, input.before));
  });
  app.delete('/:id{[0-9]{1,9}}', async (c) => {
    const before = c.req.header('content-type') ? (await readBody(c, edit.pick({ before: true }))).before : undefined;
    await removeScript(db, Number(c.req.param('id')), before);
    return c.body(null, 204);
  });
  return app;
}
