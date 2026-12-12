import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { focusCheckIn, Watches } from '../dist/watches.js';

test('restores focus, default discovery, pending announcements and explicit opt-outs', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'catbot-watches-')), 'watches.sqlite');
  let db = new Watches(path);
  const cat = { id: 'cat', title: 'Compiler', state: 'working', digest: 'a' };
  const fox = { id: 'fox', title: 'Renderer', state: 'done', digest: '' };
  try {
    assert.deepEqual(db.changes([cat,fox]), []);
    db.configure('focus', ['cat'], [cat,fox]);
    db.configure('mute', ['fox'], []);
    db.close();
    db = new Watches(path);
    assert.equal(db.context().focus, 'cat');
    const live = [{...cat,digest:'b'}, {...fox,state:'blocked'}, {...fox,id:'new',title:'Docs',state:'waiting'}];
    const pending = db.changes(live);
    assert.deepEqual(pending.map(c=>c.notice), ['Compiler has a new reply.', 'Docs is waiting.']);
    db.close();
    db = new Watches(path);
    assert.deepEqual(db.changes(live), pending);
    db.acknowledge(pending);
    assert.deepEqual(db.changes(live), []);
    assert.equal(db.context().recent, null);
    const changed = live.map(s => s.id === 'cat' ? {...s,state:'blocked'} : s);
    db.acknowledge(db.changes(changed));
    assert.equal(db.context().recent, 'cat');
    db.configure('stop', [], []);
    db.close();
    db = new Watches(path);
    assert.equal(db.active(), false);
    assert.deepEqual(db.changes(changed), []);
    db.configure('all', [], changed);
    assert.equal(db.context().watching.length, 3);
    assert.deepEqual(db.changes(changed), []);
    assert.equal(statSync(path).mode & 0o777, 0o600);
  } finally { db.close(); }
});

test('focused check-in counts only public tool steps in the current turn', async () => {
  const session = {id:'id', title:'Compiler', state:'working'};
  const entries = [{kind:'tool'}, {kind:'message',role:'user'}, {kind:'tool'}, {kind:'reasoning'}];
  const reply = await focusCheckIn(session, async () => ({state:'working',entries}));
  assert.match(reply, /1 tool step\./);
  assert.equal(await focusCheckIn(session, async () => ({state:'working',entries:[{kind:'tool'}]})), 'Compiler is still working.');
});

test('a new focused public note is included once in its watch notice', () => {
  const db = new Watches(join(mkdtempSync(join(tmpdir(), 'catbot-notes-')), 'watch.sqlite'));
  const first = {id:'a',title:'Compiler',state:'working',digest:'old'};
  try {
    db.configure('focus',[first.id],[first]);
    const after = {...first,digest:'new',publicNote:'I checked the fixtures.'};
    const changes = db.changes([after]);
    assert.equal(changes[0].notice, 'Compiler reports. I checked the fixtures.');
    db.acknowledge(changes);
    assert.deepEqual(db.changes([after]), []);
  } finally {db.close();}
});

test('sharing calls discover live routes and drop historical candidates without spoken notices', async t => {
  const { createVoiceSession } = await import('../dist/voice.js');
  const store = new Watches(join(mkdtempSync(join(tmpdir(), 'catbot-shared-')), 'watch.sqlite'));
  const first = { id: 'old', title: 'Previous', state: 'working', digest: '' };
  const second = { id: 'new', title: 'Current', state: 'waiting', digest: '' };
  let live = [first];
  const { startWatches, stopWatches } = createVoiceSession({ apiKey: 'unused', model: 'unused' },
    { watches: store }, undefined, { signal: new AbortController().signal }, undefined, async () => live);
  t.after(() => { stopWatches(); store.close(); });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  startWatches();
  await Promise.resolve();
  assert.deepEqual(store.context().watching.map(r => r.id), ['old']);
  live = [second];
  t.mock.timers.tick(2000);
  await Promise.resolve();
  assert.deepEqual(store.context().watching.map(r => r.id), ['new']);
  assert.equal(store.context().recent, null);
  store.beginWork('implicit', { at: 1, context: store.context() }, 'sol', 'driver');
  store.verifyTarget('implicit', 'new', 'implicit');
  assert.throws(() => store.verifyTarget('implicit', 'old', 'implicit'));
  live = [first, second];
  t.mock.timers.tick(2000);
  await Promise.resolve();
  assert.equal(store.context().watching.length, 2);
});
