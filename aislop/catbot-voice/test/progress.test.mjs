import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SolTurn } from '../dist/progress.js';

test('keeps interim public speech separate from private thoughts and the final answer', () => {
  const reports = [];
  const turn = new SolTurn(update => reports.push(update));
  const chunk = (sessionUpdate, messageId, text) => turn.update({
    sessionUpdate, messageId, content: { type: 'text', text },
  });
  chunk('agent_thought_chunk', 'thinking', 'private text');
  chunk('agent_message_chunk', 'note', 'I found ');
  chunk('agent_message_chunk', 'note', 'the ledger.');
  assert.deepEqual(reports, []);
  turn.update({ sessionUpdate: 'tool_call', toolCallId: 'a', title: 'sensitive command', kind: 'read', status: 'in_progress' });
  turn.update({ sessionUpdate: 'tool_call_update', toolCallId: 'a', rawOutput: 'sensitive output' });
  turn.update({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'failed' });
  turn.update({ sessionUpdate: 'plan', entries: [{content: 'Check receipts', status: 'in_progress', priority: 'high'}] });
  chunk('agent_message_chunk', 'answer', 'One receipt is missing.');
  assert.equal(turn.text, 'One receipt is missing.');
  assert.deepEqual(reports, [{ note: 'I found the ledger.' }, { activity: 'I’m working on the file lookup.' },
    { activity: 'I hit an error during the file lookup.' }, { activity: 'Here’s my current plan step. Check receipts' }]);
});

test('delivers a marked public note on completion while a tool-free prompt is still running', () => {
  const events = [];
  const turn = new SolTurn(update => events.push(update));
  const chunk = text => turn.update({ sessionUpdate: 'agent_message_chunk', messageId: 'one', content: { type: 'text', text } });
  chunk('<voice-progress>I checked the units.');
  assert.deepEqual(events, []);
  chunk('</voice-progress>');
  assert.deepEqual(events, [{ note: 'I checked the units.' }]);
  assert.equal(turn.text, '');
  chunk('The result is forty.');
  assert.equal(turn.text, 'The result is forty.');
  assert.equal(events.length, 1);
});

test('streams only provider-labeled summary sentences and ignores raw or opaque thinking', () => {
  const events = [];
  const turn = new SolTurn(e => events.push(e));
  const feed = (text, meta) => turn.update({sessionUpdate:'agent_thought_chunk', messageId:'one',
    content:{type:'text',text}, _meta:meta});
  feed('hidden reasoning', {});
  feed('encrypted-placeholder', {redacted:true});
  feed('[redacted]', {'catbot/summaryComplete':true});
  const part = {'catbot/summaryIndex':0};
  feed('Checking the ', part);
  assert.deepEqual(events, []);
  feed('units. Next', part);
  feed('unmarked content', {});
  feed('Checking the units.', {'catbot/summaryComplete':true});
  assert.deepEqual(events, [{summary:'Checking the units.'}]);
  assert.equal(turn.text,'');
});
