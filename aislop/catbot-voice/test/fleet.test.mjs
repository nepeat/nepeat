import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { realtime } from '@livekit/agents-plugin-openai';
import WebSocket, { WebSocketServer } from 'ws';
import { fleet, nextNotice } from '../dist/fleet.js';
import { startProject } from '../dist/projects.js';
import { SolSession } from '../dist/sol.js';
import { createVoiceSession } from '../dist/voice.js';
import { launchId, Watches } from '../dist/watches.js';
import { workView } from '../dist/work-monitor.js';

const operation = '1796000000000-' + 'c'.repeat(32);
const uuid = n => String(n).padStart(8, '0') + '-0000-4000-8000-000000000000';
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'catbot-fleet-'));
  const base = join(dir, 'scope');
  const store = new Watches(base + '.watches.sqlite');
  t.after(() => { store.close(); rmSync(dir, { recursive: true }); });
  const launches = [];
  const ids = new Map();
  const titles = new Map();
  const run = async args => {
    if (args[1] === 'launch') {
      launches.push(args);
      const key = args[args.indexOf('--retry-launch') + 1];
      if (!ids.has(key)) ids.set(key, uuid(ids.size + 1));
      return { outcome: { kind: 'structured', sessionId: ids.get(key) }, prompt: { outcome: 'delivered' } };
    }
    if (args[1] === 'list') return { agents: [] };
    const id = args.join(' ').match(/[0-9a-f]{8}-0000-4000-8000-0{12}/)[0];
    if (args[1] === 'show') return { kind: 'chat', orcaSessionId: id, places: [{ title: titles.get(id) }] };
    titles.set(id, args.at(-1));
    return {};
  };
  return { base, store, launches, run };
}

test('regression: one request starts several distinct agents, each bound to its own assignment', async t => {
  const { store, launches, run } = setup(t);
  store.beginWork(operation, { at: 1 }, 'sol', 'driver', { assignments: [{ task: 'parser', worker: 'opus' }, { task: 'docs', worker: 'luna' }] });
  const parser = { operationId: operation, part: 1, title: 'Parser', brief: 'Fix the parser.' };
  const docs = { operationId: operation, part: 2, title: 'Docs', brief: 'Write the docs.' };
  const one = await startProject(parser, store, run, () => undefined);
  assert.equal(store.context().focus, one.id);
  const two = await startProject(docs, store, run, () => undefined);
  assert.notEqual(one.id, two.id);
  assert.match(one.modelNote, /does not report/);
  assert.equal(store.context().focus, null, 'two new agents leave "it" ambiguous');
  assert.deepEqual(launches.map(a => a[a.indexOf('--model') + 1]), ['claude-opus-5-6', 'gpt-6-luna']);
  assert.deepEqual(launches.map(a => a[a.indexOf('--retry-launch') + 1]), [operation, launchId(operation, 2)]);
  assert.match(launchId(operation, 2), /^\d{13}-[a-f0-9]{32}$/);
  // A retry replays its own part. Reusing a part for other work, or going past the list, launches nothing.
  assert.equal((await startProject(docs, store, run, () => undefined)).id, two.id);
  const sent = launches.length;
  await assert.rejects(startProject({ ...parser, brief: 'Something else.' }, store, run), /different project.*Nothing was launched/s);
  await assert.rejects(startProject({ ...docs, part: 3 }, store, run), /no assignment 3/);
  await assert.rejects(startProject({ ...docs, model: 'opus' }, store, run), /conflicts/);
  assert.equal(launches.length, sent);
  assert.deepEqual(store.pack().map(a => a.title), ['Docs', 'Parser']);
});

test('the agent limit holds across parallel launches and frees up when agents finish', async t => {
  const { store, launches, run } = setup(t);
  store.beginWork(operation, { at: 1 }, 'sol', 'driver');
  const start = (part, live = new Map()) => startProject({ operationId: operation, part, title: 'P' + part, brief: 'b' + part },
    store, run, () => undefined, undefined, { live, limit: 2 });
  const results = await Promise.allSettled([start(1), start(2), start(3)]);
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'fulfilled', 'rejected']);
  assert.match(results[2].reason.message, /its limit/);
  assert.equal(launches.length, 2);
  await assert.rejects(start(3, new Map([[uuid(1), true], [uuid(2), true]])), /its limit/);
  await assert.rejects(start(3, new Map([[uuid(2), true]])), /its limit/, 'an agent the roster has not seen yet still counts');
  await start(1, new Map([[uuid(1), true], [uuid(2), true]])); // a replay is not a new agent
  await start(3, new Map([[uuid(1), false], [uuid(2), true]]));
  assert.equal(store.pack().length, 3);
});

test('fleet and monitor list Catbot’s agents with who needs the caller first', async t => {
  const { base, store, run } = setup(t);
  store.beginWork(operation, { at: 1 }, 'sol', 'driver');
  for (const part of [1, 2]) await startProject({ operationId: operation, part, title: 'P' + part, brief: 'b', model: 'opus' }, store, run, () => undefined);
  const live = [{ id: uuid(2), title: 'P2', state: 'working', digest: '' }, { id: 'x', title: 'Mine by hand', state: 'done', digest: '' },
    { id: uuid(1), title: 'P1', state: 'blocked', digest: '', publicNote: 'Which database?' }];
  const view = fleet(store, live);
  assert.deepEqual(view.agents.map(a => [a.title, a.model, a.needsCaller, a.latest]), [['P1', 'opus 5.6', true, 'Which database?'], ['P2', 'opus 5.6', false, null]]);
  assert.deepEqual(view.otherSessions, [{ title: 'Mine by hand', state: 'done' }]);
  assert.equal(view.running, 2);
  assert.match(await workView(base, async () => live), /2 of 6 running\n  ! P1 .*blocked\n    Which database\?\n  P2 .*working/);
});

test('notices put blocked agents first, include what finished, and group the rest', async t => {
  const { store, run } = setup(t);
  store.beginWork(operation, { at: 1 }, 'sol', 'driver');
  const { id } = await startProject({ operationId: operation, title: 'Parser', brief: 'b' }, store, run);
  store.configure('unfocus', [], []);
  const others = [10, 11, 12].map(n => ({ id: uuid(n), title: 'S' + n, state: 'working', digest: '' }));
  const parser = { id, title: 'Parser', state: 'working', digest: '' };
  store.acknowledge(store.changes([parser, ...others]), false);
  store.acknowledge(store.changes([parser, ...others]), false);
  const live = [{ ...parser, state: 'done', digest: 'n', publicNote: 'All tests pass.' }, { ...others[0], state: 'blocked' },
    ...others.slice(1).map(o => ({ ...o, state: 'done' }))];
  let next = nextNotice(store.changes(live).filter(c => c.notice));
  assert.equal(next.urgent, true);
  assert.equal(next.line, 'S10 is blocked.');
  store.acknowledge(next.changes);
  next = nextNotice(store.changes(live).filter(c => c.notice));
  assert.equal(next.urgent, false);
  assert.equal(next.line, 'Parser is done. All tests pass. S11 and S12 are done.');
  store.acknowledge(next.changes);
  assert.deepEqual(store.changes(live), []);
});

test('separate requests take turns with their own answers and only an explicit addition steers', async () => {
  const sol = new SolSession();
  sol.id = 'mock';
  const log = [];
  let finish;
  sol.connection = { close() {}, agent: { request(method, { prompt }) {
    log.push([method, prompt[0].text]);
    if (method !== 'session/prompt') return Promise.resolve({ outcome: 'injected' });
    return new Promise(resolve => { finish = () => {
      sol.turn.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer to ' + prompt[0].text } });
      resolve({ stopReason: 'end_turn' });
    }; });
  } } };
  const a = sol.ask('a');
  const b = sol.ask('b');
  const c = sol.ask('c');
  assert.deepEqual(await sol.ask('more a', undefined, undefined, undefined, undefined, undefined, undefined, undefined, true), { steering: 'injected' });
  assert.equal(log.length, 2);
  for (const [reply, text] of [[a, 'a'], [b, 'b']]) { finish(); assert.equal((await reply).reply, 'answer to ' + text); await delay(0); }
  assert.deepEqual(log.map(l => l[1]), ['a', 'more a', 'b', 'c']);
  const d = sol.ask('d');
  sol.close();
  finish();
  assert.equal((await c).reply, 'answer to c');
  await assert.rejects(d, /closed before/);
});

test('a long request frees the call, then its answer arrives as a later reply', { timeout: 20000 }, async t => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  t.after(() => { for (const client of server.clients) client.terminate(); server.close(); });
  const connected = once(server, 'connection');
  t.mock.method(realtime.RealtimeSession.prototype, 'createWsConn', async () => {
    const ws = new WebSocket('ws://127.0.0.1:' + server.address().port);
    await once(ws, 'open');
    return ws;
  });
  const answer = Promise.withResolvers();
  const { session, agent, stopWatches } = createVoiceSession({ apiKey: 'unused', model: 'gpt-realtime-2.1' },
    { ask: () => answer.promise });
  const started = session.start({ agent, record: false });
  const [ws] = await connected;
  const send = event => ws.send(JSON.stringify({ event_id: 'mock', ...event }));
  const ready = Promise.withResolvers();
  const outputs = [];
  const seen = { running: Promise.withResolvers(), final: Promise.withResolvers(), reply: Promise.withResolvers() };
  let replies = 0;
  ws.on('message', raw => {
    const event = JSON.parse(raw);
    if (event.type === 'session.update') ready.resolve();
    if (event.type === 'conversation.item.create') {
      send({ type: 'conversation.item.added', previous_item_id: event.previous_item_id, item: event.item });
      if (event.item.type === 'function_call_output') {
        outputs.push(event.item.output);
        (outputs.length === 1 ? seen.running : seen.final).resolve();
      }
    }
    if (event.type === 'response.create') {
      const response = { id: 'r' + ++replies + 'x', status: 'in_progress', output: [], metadata: event.response.metadata };
      send({ type: 'response.created', response });
      send({ type: 'response.done', response: { ...response, status: 'completed' } });
      if (outputs.length > 1) seen.reply.resolve();
    }
  });
  try {
    send({ type: 'session.created', session: {} });
    await started;
    await ready.promise;
    const response = { id: 'r1', status: 'in_progress', output: [] };
    const tool = { id: 'tool', type: 'function_call', call_id: 'call', name: 'ask_sol', arguments: JSON.stringify({ request: 'audit it' }) };
    send({ type: 'response.created', response });
    send({ type: 'response.output_item.added', response_id: 'r1', output_index: 0, item: tool });
    send({ type: 'conversation.item.added', item: tool });
    send({ type: 'response.output_item.done', response_id: 'r1', output_index: 0, item: tool });
    send({ type: 'response.done', response: { ...response, status: 'completed', output: [tool] } });
    await seen.running.promise;
    assert.deepEqual(JSON.parse(outputs[0]), { status: 'running' });
    answer.resolve({ reply: 'the audit is clean' });
    await seen.final.promise;
    assert.deepEqual(JSON.parse(outputs[1]), { reply: 'the audit is clean' });
    await seen.reply.promise;
  } finally {
    answer.resolve({ reply: 'x' });
    stopWatches();
    await session.close();
  }
});
