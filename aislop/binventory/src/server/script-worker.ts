import { parentPort } from 'node:worker_threads';
import variant from '@jitl/quickjs-singlefile-mjs-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';

// This file is started on its own, so it can only import packages and types.
import type { ScriptJob, ScriptOutcome } from './script-runner.js';

const MEMORY_BYTES = 8 * 1024 * 1024;
const STACK_BYTES = 256 * 1024;
const RUN_MS = 100;
const MAX_RESULT_LENGTH = 20_000;
const FILE = 'script';

const quickjs = await newQuickJSWASMModuleFromVariant(variant);

function cpuMilliseconds(): number {
  const { user, system } = process.threadCpuUsage?.() ?? process.cpuUsage();
  return (user + system) / 1000;
}

function explain(error: unknown): ScriptOutcome {
  const { name, message, stack } = Object(error) as { name?: unknown; message?: unknown; stack?: unknown };
  if (message === 'interrupted') return { ok: false, error: `It took longer than ${RUN_MS} ms` };
  if (message === 'out of memory') return { ok: false, error: 'It used more than 8 MB of memory' };
  const line = Number(new RegExp(`${FILE}:(\\d+)`).exec(String(stack))?.[1]) - 1;
  const text = typeof message === 'string' ? `${String(name)}: ${message}` : `It threw ${JSON.stringify(error)}`;
  return { ok: false, error: text.slice(0, 300), ...(line > 0 && { line }) };
}

function run({ source, codes }: ScriptJob): ScriptOutcome {
  const runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(MEMORY_BYTES);
  runtime.setMaxStackSize(STACK_BYTES);
  const context = runtime.newContext();
  const program = `JSON.stringify((function (codes) { 'use strict';\n${source}\n})(${JSON.stringify(codes)})) ?? 'null'`;
  const end = cpuMilliseconds() + RUN_MS;
  runtime.setInterruptHandler(() => cpuMilliseconds() > end);
  const result = context.evalCode(program, FILE);
  if (result.error) return explain(context.dump(result.error));
  if (context.typeof(result.value) !== 'string') return { ok: false, error: 'It did not return plain data' };
  const json = context.getString(result.value);
  if (json.length > MAX_RESULT_LENGTH) return { ok: false, error: 'It returned too much' };
  result.value.dispose();
  context.dispose();
  runtime.dispose();
  return { ok: true, value: JSON.parse(json) as unknown };
}

parentPort!.on('message', (job: ScriptJob) => {
  let outcome: ScriptOutcome;
  try {
    outcome = run(job);
  } catch {
    outcome = { ok: false, error: 'It could not be run' };
  }
  parentPort!.postMessage(outcome);
});
parentPort!.postMessage('ready');
