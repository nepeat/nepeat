import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createVoiceSession, solQuery, transcriptionPrompt } from '../dist/voice.js';

test('regression: ask_sol exposes a structured worker field and Sol receives it', () => {
  const { agent, stopWatches } = createVoiceSession({ apiKey: 'unused', model: 'gpt-realtime-2.1' }, {});
  try {
    const tool = agent.toolCtx.functionTools.ask_sol;
    const parsed = tool.parameters.parse({ request: 'Design the importer.', worker: ' Opus 5.5 ' });
    assert.equal(parsed.worker, 'Opus 5.5');
    assert.equal(tool.parameters.parse({ request: 'hi' }).worker, undefined);
    assert.equal(tool.parameters.parse({ request: 'x', workspace: ' KneePete ' }).workspace, 'KneePete');
  } finally { stopWatches(); }
  const query = solQuery('Design the importer in the nepeat workspace.', 'Opus 5.5');
  assert.ok(query.startsWith('Design the importer in the nepeat workspace.\n\nCaller-assigned worker model: "Opus 5.5" (claude).'));
  assert.match(query, /start_project with model "claude-opus-5-5"/);
  assert.equal(solQuery('What time is it?'), 'What time is it?');
  // A misheard workspace still reaches start_project, where an unknown name asks instead of launching by default.
  const placed = solQuery('Have Opus fix it.', 'Opus 5.5', 'KneePete');
  assert.match(placed, /Caller-named workspace, as heard: "KneePete"\. .*pass it to start_project as worktree and ask the caller if it cannot be resolved/);
  assert.match(placed, /model "claude-opus-5-5"/);
});

test('the transcription hint names every worker and nothing personal', () => {
  for (const family of ['Astra', 'Sol', 'Luna', 'Mythos', 'Fable', 'Opus', 'Sonnet', 'Haiku']) assert.ok(transcriptionPrompt.includes(family));
  assert.doesNotMatch(transcriptionPrompt, /nepeat|erin|\d{17}/i);
});

test('a misheard worker asks for clarification and the corrected handoff still carries the earlier dialogue', async t => {
  const calls = [];
  const sol = {async ask(...args){ calls.push(args); return {reply:'working on the importer'}; }};
  const {agent, stopWatches} = createVoiceSession({apiKey:'unused',model:'gpt-realtime-2.1'},sol);
  t.after(stopWatches);
  t.mock.method(agent,'getActivityOrThrow',()=>({}));
  const recent = [{type:'message', role:'user', textContent:'The second project is the importer.'}];
  const opts = {toolCallId:'fake-call', abortSignal:new AbortController().signal, ctx:{
    session:{history:{items:recent}}, filler:(_cue,_options,run)=>run(),
  }};
  const ask = agent.toolCtx.functionTools.ask_sol;
  assert.ok((await ask.execute({request:'use octopus for that one',worker:'octopus'},opts)).clarification);
  assert.equal(calls.length,0);
  await ask.execute({request:'yeah, do that one',worker:'opus'},opts);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0][6], { worker: 'opus', workspace: undefined, assignments: undefined });
  assert.match(calls[0][0],/claude-opus-5-6/);
  assert.deepEqual(JSON.parse(calls[0][1]).recent.map(m=>m.text),['The second project is the importer.']);
});
