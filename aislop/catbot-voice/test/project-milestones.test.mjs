import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startProject } from '../dist/projects.js';
import { publicProjectName } from '../dist/public-text.js';
import { CallProjects } from '../dist/project-milestones.js';
import { Watches } from '../dist/watches.js';

const id = '11111111-1111-4444-8888-111111111111';
const operation = '1796000000000-' + 'a'.repeat(32);
const row = (id, text) => ({ id, digest: createHash('sha256').update(text).digest('hex') });
const marker = code => '<voice-milestone ' + operation + ' ' + code + '>';
test('only deliberate, receipt-bound project events reach chat and the latest optional idle readout', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'catbot-project-test-'));
  const db = join(dir, 'watches');
  const store = new Watches(db);
  const toolStore = new Watches(db);
  t.after(() => { store.close(); toolStore.close(); rmSync(dir, { recursive: true }); });
  const end = new AbortController();
  const events = [];
  const transcript = { signal: end.signal, readouts: true, milestone: e => events.push(e) };
  const projects = new CallProjects(store, transcript);
  store.beginWork(operation, { at: 0 }, 'sol', 'driver');
  projects.requestReceipt(operation);
  toolStore.confirmLaunch('other', id, 'Other');
  projects.poll([row(id, marker('complete'))]);
  assert.deepEqual(events, []);
  const launch = { operationId: operation, agent: 'codex', title: 'Compiler', brief: 'private prompt' };
  const run = async args => {
    if (args[1] === 'launch') {
      assert.match(args.at(-1), /standalone public assistant/);
      assert.ok(args.at(-1).includes(operation));
      return { outcome: { kind: 'structured', sessionId: id }, prompt: { outcome: 'delivered' } };
    }
    if (args[1] === 'show') return { orcaSessionId: id, kind: 'chat', places: [{ title: 'Compiler' }] };
    assert.equal(args[1], 'rename');
    return {};
  };
  await startProject(launch, toolStore, run);
  projects.poll([row('unrelated', marker('complete'))]);
  projects.poll([row(id, marker('complete') + '\nprivate data')]);
  projects.poll([row(id, marker('complete').replace(operation, 'other'))]);
  assert.deepEqual(events, []);
  projects.poll([row(id, marker('plan-ready'))]);
  projects.poll([row(id, marker('checks-passed'))]);
  projects.poll([row(id, marker('checks-passed'))]);
  assert.equal(events.length, 2);
  assert.ok(events.every(e => e.project === 'Compiler' && e.time > 0 && e.id.startsWith(id + '/' + operation)));
  assert.notEqual(events[0].id, events[1].id);
  const lines = [];
  let interrupted = false;
  const handle = { chatItems: [{ id: 'readout-speech' }], addDoneCallback() {}, interrupt() { interrupted = true; } };
  const speak = line => { lines.push(line); return handle; };
  projects.speakIfIdle(false, speak);
  assert.deepEqual(lines, []);
  projects.speakIfIdle(true, speak);
  assert.deepEqual(lines, ['Compiler. ' + events[1].text]);
  assert.ok(projects.isReadout('readout-speech'));
  assert.equal(projects.isReadout('other-speech'), false);
  projects.poll([row(id, marker('complete'))]);
  projects.speakIfIdle(true, speak);
  assert.equal(lines.length, 1);
  end.abort();
  assert.equal(interrupted, true);
  assert.equal(store.launchReceipt(operation), undefined);
  projects.poll([row(id, marker('needs-input'))]);
  projects.speakIfIdle(true, speak);
  assert.equal(lines.length, 1);
  assert.equal(events.length, 3);
});

test('unconfirmed or opaque names use a safe project label', () => {
  for (const title of ['path/to/private', 'secret=sk-123456789', '@everyone', 'name\nspoof',
    'a'.repeat(80)]) assert.equal(publicProjectName(title), '');
  assert.equal(publicProjectName('Catbot Voice Transcripts'), 'Catbot Voice Transcripts');
});

test('readouts are opt-in and each launched project keeps its own latest pending event', async () => {
  const secondOp = operation.replace(/a/g, 'b');
  const other = '22222222-2222-4444-8888-222222222222';
  for (const readouts of [false, true]) {
    const signal = new AbortController();
    const events = [];
    const store = {
      requestLaunchReceipt() {}, forgetLaunch() {}, launches: op => [op],
      launchReceipt(op) { return op === operation ? { session: id, title: 'One' } : { session: other, title: 'Two' }; },
    };
    const live = [row(id, marker('plan-ready')), row(other, '<voice-milestone ' + secondOp + ' checks-passed>')];
    const projects = new CallProjects(store, { signal: signal.signal, readouts, milestone: e => events.push(e) });
    projects.requestReceipt(operation);
    projects.requestReceipt(secondOp);
    projects.poll(live);
    live[0] = row(id, marker('complete'));
    projects.poll(live);
    const lines = [];
    let finish;
    const speak = line => {
      lines.push(line);
      return { chatItems: [], addDoneCallback(cb) { finish = cb; }, interrupt() {} };
    };
    projects.speakIfIdle(true, speak);
    finish?.();
    projects.speakIfIdle(true, speak);
    assert.deepEqual(lines, readouts ? ['One. ' + events[2].text, 'Two. ' + events[1].text] : []);
    signal.abort();
    projects.poll([row(id, marker('needs-input'))]);
    assert.equal(events.length, 3);
  }
});
