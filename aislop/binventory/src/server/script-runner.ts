import { Worker } from 'node:worker_threads';
import type { ScriptCode } from '../shared/scripts.js';

export interface ScriptJob {
  source: string;
  codes: ScriptCode[];
}
export type ScriptOutcome = { ok: true; value: unknown } | { ok: false; error: string; line?: number };

export interface ScriptRunner {
  run(job: ScriptJob): Promise<ScriptOutcome>;
  close(): Promise<void>;
}

const START_MS = 10_000;
// The worker stops a script itself after 100 ms, but not during one long built-in call.
const KILL_MS = 1_000;

const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';

function nextMessage<T>(worker: Worker, milliseconds: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const settle = (finish: () => void) => {
      clearTimeout(timer);
      worker.off('message', onMessage).off('error', onError).off('exit', onExit);
      finish();
    };
    const onMessage = (message: T) => settle(() => resolve(message));
    const onError = (error: unknown) => settle(() => reject(error));
    const onExit = () => settle(() => reject(new Error('The script worker stopped')));
    const timer = setTimeout(() => settle(() => reject(new Error('The script worker did not answer'))), milliseconds);
    worker.on('message', onMessage).on('error', onError).on('exit', onExit);
  });
}

/** Runs one script at a time in a separate thread, which is replaced after every failure. */
export function createScriptRunner(): ScriptRunner {
  let worker: Worker | null = null;
  let last: Promise<unknown> = Promise.resolve();

  const stop = async () => {
    const stopped = worker;
    worker = null;
    await stopped?.terminate();
  };

  const start = async (): Promise<Worker> => {
    if (worker) return worker;
    const started = new Worker(new URL(`./script-worker.${extension}`, import.meta.url), {
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    });
    worker = started;
    started.on('error', () => undefined);
    started.on('exit', () => {
      if (worker === started) worker = null;
    });
    await nextMessage(started, START_MS);
    started.unref();
    return started;
  };

  const run = async (job: ScriptJob): Promise<ScriptOutcome> => {
    let ready: Worker;
    try {
      ready = await start();
    } catch (error) {
      await stop();
      throw error;
    }
    const answer = nextMessage<ScriptOutcome>(ready, KILL_MS);
    ready.postMessage(job);
    const outcome = await answer.catch((): ScriptOutcome => ({ ok: false, error: 'It took too long and was stopped' }));
    if (!outcome.ok) await stop();
    return outcome;
  };

  return {
    run(job) {
      const result = last.then(() => run(job));
      last = result.catch(() => undefined);
      return result;
    },
    async close() {
      await last;
      await stop();
    },
  };
}
