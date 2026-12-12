import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { VoiceState, discordCallKey } from '../dist/voice-state.js';

const model = 'gpt-6.2-sol';
function base(t) {
  const dir = mkdtempSync(join(tmpdir(), 'catbot-sqlite-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'controller-workspace');
}

test('imports legacy pointers and pending handoff once; partial migration rolls back', t => {
  const path = base(t);
  const id = '92251dfb-52c7-44ab-acab-bfa93c1b7cce';
  const handoff = { time: new Date().toISOString(), recent: [] };
  writeFileSync(path + '.driver', JSON.stringify({ model:'claude-opus-5-5', handoff }));
  writeFileSync(path + '.thread', id);
  writeFileSync(path + '.claude-opus-5-5.thread', 'bad');
  assert.throws(() => new VoiceState(path, model, true), /Invalid legacy/);
  writeFileSync(path + '.claude-opus-5-5.thread', id);
  assert.ok(existsSync(path + '.driver'));
  const db = new VoiceState(path, model, true);
  assert.equal(existsSync(path + '.driver'), false);
  assert.deepEqual(db.driver(), { model:'claude-opus-5-5', handoff });
  assert.equal(db.thread(model), id);
  assert.equal(db.thread('claude-opus-5-5'), id);
  db.saveDriver(model);
  db.close();
  const again = new VoiceState(path, model, true);
  assert.deepEqual(again.driver(), { model, handoff:undefined });
  assert.equal(statSync(path + '.voice.sqlite').mode & 0o777, 0o600);
  again.close();
});

test('restores bounded, ordered completed turns only for the same Discord call; old writers cannot modify a new call', t => {
  const path = base(t);
  const key = discordCallKey('g','c','s');
  const first = new VoiceState(path, model, true);
  const call = first.beginCall(key);
  for (let i=0; i<10; i++) call.record('user', 'id'+i, String(i), i);
  call.record('user', 'id9', 'duplicate', 99);
  const second = new VoiceState(path, model, true);
  const resumed = second.beginCall(key);
  assert.deepEqual(resumed.history.map(m=>m.text), ['2','3','4','5','6','7','8','9']);
  call.forget();
  call.record('assistant', 'late', 'old writer', 11);
  assert.deepEqual(second.beginCall(key).history, resumed.history);
  const fresh = second.beginCall(discordCallKey('g','other','s'));
  assert.deepEqual(fresh.history, []);
  fresh.record('assistant','new','fresh',12);
  fresh.forget();
  assert.deepEqual(second.beginCall(discordCallKey('g','other','s')).history, []);
  second.close(); first.close();
});

test('disabling local transcripts clears persisted dialogue and pending context', t => {
  const path = base(t);
  const db = new VoiceState(path, model, true);
  db.beginCall('key').record('user','id','private',1);
  db.saveDriver(model, { time:new Date().toISOString(), recent:[], summary:'private' });
  db.close();
  // A previous release already migrated the row but retained its plaintext source.
  writeFileSync(path + '.driver', JSON.stringify({ model, handoff: { time:new Date().toISOString(), recent:[], summary:'private' } }));
  const quiet = new VoiceState(path, model, false);
  assert.equal(existsSync(path + '.driver'), false);
  assert.equal(quiet.beginCall('key'), undefined);
  assert.equal(quiet.driver().handoff, undefined);
  quiet.close();
  const enabled = new VoiceState(path, model, true);
  assert.deepEqual(enabled.beginCall('key').history, []);
  enabled.close();
});
