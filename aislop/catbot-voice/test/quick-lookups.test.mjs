import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memorySnapshot } from '../dist/memory.js';
import { sessionCounts } from '../dist/watches.js';

test('memory distinguishes available and unused RAM and reports decimal gigabytes', () => {
  const reading = memorySnapshot('MemTotal:  1953125 kB\nMemFree:  97656 kB\nMemAvailable: 976562 kB\n');
  assert.deepEqual(reading, { availableGB: 1, freeGB: 0.1, totalGB: 2 });
  assert.throws(() => memorySnapshot('MemFree:  0 kB'), /unavailable/);
});

test('open count includes a newly connected agent without a session ID and omits detached panes and shells', async () => {
  const agents = [{ kind: 'chat', orcaSessionId: 'c' }, { kind: 'chat', orcaSessionId: 'c' },
    { kind: 'terminal', orcaSessionId: 'existing' }];
  const pane = { tabId: 'tab', leafId: 'one', connected: true, agentIdentity: 'codex' };
  const terminals = [pane, pane, { ...pane, leafId: 'two', agentIdentity: 'claude' },
    { ...pane, leafId: 'three', orphaned: true }, { ...pane, leafId: 'four', connected: false },
    { ...pane, leafId: 'five', agentIdentity: null }];
  const run = async ([list]) => list === 'agent' ? { agents } : { terminals };
  assert.deepEqual(await sessionCounts(run), { open: 3, nativeChats: 1, agentTerminals: 2 });
  await assert.rejects(sessionCounts(async () => ({ truncated: true })), /incomplete/);
});

test('background readouts wait twelve seconds after either speaker finishes', async t => {
  const { createVoiceSession } = await import('../dist/voice.js');
  const { CallProjects } = await import('../dist/project-milestones.js');
  const { voice } = await import('@livekit/agents');
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const seen = [];
  t.mock.method(CallProjects.prototype, 'poll', async () => {});
  t.mock.method(CallProjects.prototype, 'speakIfIdle', quiet => seen.push(quiet));
  const { agent, session, startWatches, stopWatches } = createVoiceSession({ apiKey: 'unused', model: 'gpt-realtime-2.1' },
    { watches: { active: () => false, acknowledge() {} } }, undefined, { signal: new AbortController().signal }, undefined, async () => []);
  t.after(stopWatches);
  Object.defineProperty(session, 'agentState', { get: () => 'listening' });
  Object.defineProperty(session, 'userState', { get: () => 'listening' });
  t.mock.method(agent, 'getActivityOrThrow', () => ({}));
  startWatches();
  await Promise.resolve();
  for (const [time, event] of [[12000], [13000, 'UserStateChanged'], [24000], [25000, 'AgentStateChanged'], [37001]]) {
    now = time;
    if (event) session.emit(voice.AgentSessionEventTypes[event], { oldState: 'speaking', newState: 'listening' });
    t.mock.timers.tick(2000);
    await Promise.resolve();
  }
  assert.deepEqual(seen, [false, true, false, false, false, true]);
});
