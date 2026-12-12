import { test } from 'node:test';
import assert from 'node:assert/strict';
import { announce, scopeAnnouncement } from '../dist/announcements.js';

test('only announcement speech replaces the response input and disables tools', () => {
  const normal = { type: 'response.create', response: { instructions: 'Listen to the caller.' } };
  assert.equal(scopeAnnouncement(normal), normal);
  const audio = { type: 'input_audio_buffer.append', audio: 'AA==' };
  assert.equal(scopeAnnouncement(audio), audio);

  const line = 'I’m still checking the ledger.';
  const options = announce({ generateReply: options => options }, line);
  const event = { type: 'response.create', event_id: 'update', response: {
    instructions: 'Call instructions\n' + options.instructions, metadata: { client_event_id: 'update' },
  } };
  const result = scopeAnnouncement(event);
  assert.deepEqual(result.response.input, [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: line }] }]);
  assert.equal(result.response.tool_choice, 'none');
  assert.deepEqual(result.response.tools, []);
  assert.equal(result.response.metadata.client_event_id, 'update');
  assert.ok(!result.response.instructions.includes(line));
  assert.throws(() => announce({}, '  '), /empty/);
});
