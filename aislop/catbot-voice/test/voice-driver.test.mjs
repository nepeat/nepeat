import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { driverChoice, VoiceDriver } from '../dist/voice-driver.js';

test('driver accepts family, provider, exact version and harness-only defaults', () => {
  assert.equal(driverChoice('Claude Opus 5.5').agent, 'claude');
  assert.equal(driverChoice('GPT-6.2-Astra').agent, 'codex');
  assert.equal(driverChoice(undefined, 'claude').family, 'opus');
  assert.equal(driverChoice(undefined, 'codex').family, 'sol');
  assert.throws(() => driverChoice('opus', 'codex'), /conflict/);
  assert.throws(() => driverChoice('opus 4.5'), /version/);
});

test('switch is atomic, rejects overlapping work, and survives reopening', async t => {
  const state = await mkdtemp(join(tmpdir(), 'catbot-driver-'));
  const before = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = state;
  t.after(async () => {
    if (before === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = before;
    await rm(state, { recursive: true, force: true });
  });
  const turn = Promise.withResolvers();
  const opened = [];
  const connect = selection => ({
    selection, connected: true, close() { this.connected = false; },
    async open() {
      opened.push(selection.family);
      if (selection.family === 'haiku') throw new Error('unavailable');
    },
    async ask() { await turn.promise; return { reply: selection.family }; },
  });
  const first = new VoiceDriver(connect);
  await first.open('tester');
  const originalStore = first.watches;
  assert.equal(first.status().model, 'sol');
  const pending = first.ask('test');
  assert.match((await first.switch('opus')).error, /busy/);
  turn.resolve();
  assert.equal((await pending).reply, 'sol');
  assert.equal((await first.switch('opus')).active.harness, 'claude');
  assert.equal((await first.ask('test')).reply, 'opus');
  assert.equal(first.watches, originalStore);
  assert.equal((await first.switch('haiku')).active.model, 'opus');
  assert.equal((await first.switch('opus')).active.model, 'opus');
  assert.deepEqual(opened, ['sol', 'opus', 'haiku']);
  first.close();
  const second = new VoiceDriver(connect);
  await second.open('tester');
  assert.equal(second.status().model, 'opus');
  assert.equal((await second.switch('astra')).active.harness, 'codex');
  assert.equal((await second.ask('test')).reply, 'astra');
  second.close();
});

test('handoff uses the caller’s history once, survives restart when enabled, and stays in memory when private logging is off', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'catbot-context-'));
  const previous = { state: process.env.XDG_STATE_HOME, logging: process.env.CATBOT_TRANSCRIPTS };
  process.env.XDG_STATE_HOME = dir;
  t.after(async () => {
    for (const [key, value] of [['XDG_STATE_HOME', previous.state], ['CATBOT_TRANSCRIPTS', previous.logging]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const handoff = { time: new Date().toISOString(), from: 'sol', summary: 'Caller means the violet folder.',
    recent: [{ role: 'user', text: 'Call it violet.', interrupted: false }] };
  const seen = [];
  const connect = selection => ({
    selection, connected: true, async open() {}, close() {},
    async ask(...args) { seen.push(args[5]); return { reply: 'ok' }; },
  });
  for (const logging of ['1', '0']) {
    process.env.CATBOT_TRANSCRIPTS = logging;
    const d = new VoiceDriver(connect);
    await d.open(logging);
    await d.switch('opus', undefined, handoff);
    d.close();
    const resumed = new VoiceDriver(connect);
    await resumed.open(logging);
    await resumed.ask('what folder?');
    assert.deepEqual(seen.at(-1), logging === '1' ? handoff : undefined);
    await resumed.ask('and now?');
    assert.equal(seen.at(-1), undefined);
    await resumed.switch('astra', undefined, handoff);
    await resumed.ask('which folder?');
    assert.deepEqual(seen.at(-1), handoff);
    resumed.close();
  }
});

test('an empty handoff and a misheard model leave the pending context for the next real request', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'catbot-misheard-'));
  const old = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = dir;
  t.after(async () => {
    if (old === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = old;
    await rm(dir, {recursive:true,force:true});
  });
  const calls = [];
  const driver = new VoiceDriver(selection => ({
    selection, connected:true, async open(){}, close(){},
    async ask(...args){ calls.push(args); return {reply:'ok'}; },
  }));
  await driver.open('test');
  t.after(() => driver.close());
  const handoff = {time:new Date().toISOString(),recent:[{role:'user',text:'The second option is the importer.'}]};
  await driver.switch('opus', undefined, handoff);
  assert.ok((await driver.switch('octopus')).error);
  assert.ok((await driver.ask('  ')).steering);
  assert.equal(calls.length, 0);
  await driver.ask('yeah, do that one');
  assert.deepEqual(calls[0][5], handoff);
  await driver.ask('how is it going?');
  assert.equal(calls[1][5], undefined);
});

test('local state opens without ACP and overlapping requests share a bounded, retryable handshake', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'catbot-lazy-'));
  const old = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = dir;
  const stuck = Promise.withResolvers();
  let starts = 0, closed = 0;
  const driver = new VoiceDriver(selection => ({
    connected: true, selection,
    async open() { if (++starts === 1) await stuck.promise; },
    close() { closed++; this.connected = false; },
    async ask() { return { reply: 'ready' }; },
  }));
  t.after(async () => {
    driver.close();
    if (old === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = old;
    await rm(dir, { recursive: true });
  });
  await driver.open('test');
  assert.equal(starts, 0);
  assert.ok(driver.state.beginCall('test'));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const one = driver.ask('first');
  const two = driver.ask('second');
  assert.equal(starts, 1);
  t.mock.timers.tick(20000);
  assert.ok((await one).steering);
  assert.ok((await two).steering);
  assert.equal(closed, 1);
  assert.equal((await driver.ask('retry')).reply, 'ready');
  stuck.resolve();
  assert.equal(starts, 2);
});
