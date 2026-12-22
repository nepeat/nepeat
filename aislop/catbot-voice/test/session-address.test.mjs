import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messageAddress, sendPrompt } from '../dist/session-address.js';
import { orca, OrcaError } from '../dist/watches.js';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const id = '11111111-2222-3333-4444-555555555555';
function host(kind, terminals = [{ handle: 'term_live', tabId: 'tab', leafId: 'leaf', connected: true, orphaned: false }]) {
  const commands = [];
  const run = async args => {
    commands.push(args);
    if (args[0] === 'agent') return { orcaSessionId: id, kind, places: [{ paneKey: 'tab:leaf', title: 'Importer' }] };
    if (args[0] === 'terminal') return { terminals };
    if (args[0] === 'orchestration') return { messageId: 'msg_1' };
    throw new Error('unexpected ' + args.join(' '));
  };
  return { commands, run };
}

test('regression: a follow-up to a terminal worker goes to its pane handle, not its session ID', async () => {
  const { commands, run } = host('terminal');
  const result = await sendPrompt(id, 'run the tests again', run);
  assert.equal(result.delivery, 'queued');
  assert.equal(result.to, 'term_live');
  assert.deepEqual(result.message, { messageId: 'msg_1' });
  assert.match(result.note, /unconfirmed/);
  assert.deepEqual(commands.at(-1), ['orchestration', 'send', '--to', 'term_live', '--subject', 'Voice follow-up', '--body', 'run the tests again']);
  assert.ok(!commands.flat().includes('orca_session_id:' + id + '\0'));
});

test('a native chat keeps session-ID delivery', async () => {
  const { commands, run } = host('chat');
  await sendPrompt(id, 'hi', run);
  assert.deepEqual(commands.at(-1), ['agent', 'send', '--id', 'orca_session_id:' + id, '--text', 'hi']);
  assert.ok(!commands.some(c => c[0] === 'orchestration'), 'no caller terminal needed');
  const steered = await sendPrompt(id, 'stop that', run, true);
  assert.equal(steered.delivery, 'steered');
  assert.equal(commands.at(-1).at(-1), '--now');
});

test('no single live pane, a closed session or an odd handle sends nothing', async () => {
  for (const terminals of [[], [
    { handle: 'term_a', tabId: 'tab', leafId: 'leaf', connected: true, orphaned: false },
    { handle: 'term_b', tabId: 'tab', leafId: 'leaf', connected: true, orphaned: false }],
    [{ handle: 'term_a', tabId: 'tab', leafId: 'leaf', connected: false, orphaned: false }],
    [{ handle: '--to', tabId: 'tab', leafId: 'leaf', connected: true, orphaned: false }]]) {
    const { commands, run } = host('terminal', terminals);
    await assert.rejects(sendPrompt(id, 'x', run));
    assert.ok(!commands.some(c => c[0] === 'orchestration'));
  }
  await assert.rejects(messageAddress(id, async () => ({ orcaSessionId: 'other', places: [{}] })), /no longer open/);
  await assert.rejects(messageAddress(id, async () => ({ orcaSessionId: id, kind: 'weird', places: [{}] })), /unknown session kind/);
});

test('regression: headless catbot reports follow-ups unavailable instead of spoofing a sender or retrying', async () => {
  const commands = [];
  const run = async args => {
    commands.push(args);
    if (args[0] === 'agent') return { orcaSessionId: id, kind: 'terminal', places: [{ paneKey: 'tab:leaf', title: 'x' }] };
    if (args[0] === 'terminal' && args[1] === 'list') return { terminals: [{ handle: 'term_live', tabId: 'tab', leafId: 'leaf', connected: true, orphaned: false }] };
    throw new OrcaError('no_active_sender_terminal');
  };
  await assert.rejects(sendPrompt(id, 'continue', run), /unavailable.*headless service\. Nothing was sent/);
  const sends = commands.filter(c => c[0] === 'orchestration');
  assert.equal(sends.length, 1, 'no retry');
  assert.ok(!sends[0].includes('--from'), 'no borrowed sender');
  assert.ok(!commands.some(c => c[0] === 'terminal' && c[1] === 'send'), 'never types into the pane');
  // Other Orca failures keep their own error.
  await assert.rejects(sendPrompt(id, 'x', async args => run(args).catch(() => { throw new OrcaError('target_gone'); })), e => e.code === 'target_gone');
});

test('orca() drops inherited Orca caller identity and surfaces the host error code', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'catbot-orca-'));
  const bin = join(dir, 'orca');
  // Stand-in host: like the real CLI, sending needs a caller terminal from the environment.
  await writeFile(bin, `#!/bin/sh
if [ -n "$ORCA_TERMINAL_HANDLE" ]; then echo '{"ok":true,"result":{"sender":"inherited"}}'; exit 0; fi
echo '{"ok":false,"error":{"code":"no_active_sender_terminal","message":"x"}}'; exit 1
`);
  await chmod(bin, 0o700);
  const saved = { bin: process.env.CATBOT_ORCA_BIN, handle: process.env.ORCA_TERMINAL_HANDLE };
  process.env.CATBOT_ORCA_BIN = bin;
  process.env.ORCA_TERMINAL_HANDLE = 'term_someone_else';
  t.after(async () => {
    for (const [k, v] of [['CATBOT_ORCA_BIN', saved.bin], ['ORCA_TERMINAL_HANDLE', saved.handle]]) v === undefined ? delete process.env[k] : process.env[k] = v;
    await rm(dir, { recursive: true, force: true });
  });
  await assert.rejects(orca(['orchestration', 'send', '--to', 'term_x']), e => e instanceof OrcaError && e.code === 'no_active_sender_terminal');
});
