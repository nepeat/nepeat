import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { realtime } from '@livekit/agents-plugin-openai';
import WebSocket, { WebSocketServer } from 'ws';
import { createVoiceSession } from '../dist/voice.js';
import { createHash } from 'node:crypto';
import { CallProjects } from '../dist/project-milestones.js';

test('public dialogue needs a successful input or committed audio reply, with private logging disabled',
  { timeout: 10000 }, async t => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    t.after(() => { for (const peer of server.clients) peer.terminate(); server.close(); });
    const connected = once(server, 'connection');
    t.mock.method(realtime.RealtimeSession.prototype, 'createWsConn', async () => {
      const socket = new WebSocket('ws://127.0.0.1:' + server.address().port);
      await once(socket, 'open');
      return socket;
    });
    let silenceOffset = 0;
    const actualNow = performance.now.bind(performance);
    t.mock.method(performance, 'now', () => actualNow() + silenceOffset);
    const rows = [];
    const spoken = Promise.withResolvers();
    const op = 'test-launch';
    const watches = { active: () => false, acknowledge() {}, requestLaunchReceipt() {}, forgetLaunch() {}, launches: op => [op], launchReceipt() { return { session: 'child', title: 'Compiler' }; } };
    const poll = CallProjects.prototype.poll;
    t.mock.method(CallProjects.prototype, 'poll', function (live) {
      this.requestReceipt(op);
      poll.call(this, live);
    });
    const { session, agent, startWatches, stopWatches } = createVoiceSession({ apiKey: 'unused', model: 'gpt-realtime-2.1' },
      { watches }, undefined, { signal: new AbortController().signal, readouts: true,
        milestone(event) { rows.push([event.project, event.text]); }, record(speaker, words) {
        rows.push([speaker, words]);
        if (speaker === 'Catbot') spoken.resolve();
      } }, undefined, async () => [{ id: 'child', digest: createHash('sha256').update('<voice-milestone test-launch complete>').digest('hex') }]);
    const started = session.start({ agent, record: false });
    const [peer] = await connected;
    const send = event => peer.send(JSON.stringify(event));
    const options = Promise.withResolvers();
    function answer(id, words, metadata) {
      const response = { id: 'r-' + id, status: 'in_progress', output: [], metadata };
      const item = { type: 'message', id, role: 'assistant', status: 'in_progress', content: [] };
      const part = { type: 'output_audio', transcript: words };
      const ids = { response_id: response.id, item_id: item.id, output_index: 0, content_index: 0 };
      send({ type: 'response.created', response });
      send({ type: 'response.output_item.added', ...ids, item });
      send({ type: 'conversation.item.added', item });
      send({ type: 'response.content_part.added', ...ids, part });
      send({ type: 'response.output_audio.delta', ...ids, delta: Buffer.alloc(960).toString('base64') });
      send({ type: 'response.output_audio_transcript.delta', ...ids, delta: words });
      item.content.push(part);
      item.status = 'completed';
      send({ type: 'response.output_item.done', ...ids, item });
      send({ type: 'response.done', response: { ...response, status: 'completed', output: [item] } });
      return item;
    }
    peer.on('message', raw => {
      const event = JSON.parse(raw);
      if (event.type === 'session.update') options.resolve(event.session);
      if (event.type === 'response.create') {
        assert.deepEqual(event.response.tools, []);
        assert.equal(event.response.input[0].content[0].text, 'Compiler. I finished the requested work.');
        answer('readout', 'Compiler. I finished the requested work.', event.response.metadata);
      }
    });
    try {
      send({ type: 'session.created', session: {} });
      await started;
      assert.equal((await options.promise).audio.input.transcription.model, 'gpt-4o-mini-transcribe');
      send({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'failed', content_index: 0, delta: 'partial' });
      send({ type: 'conversation.item.input_audio_transcription.failed', item_id: 'failed', content_index: 0,
        error: { message: 'synthetic ASR error', type: 'test' } });
      send({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'caller',
        status: 'in_progress', transcript: 'interim' });
      send({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'caller', transcript: 'hello' });

      const item = answer('reply', 'good morning');
      await spoken.promise;

      // Probe the shared SDK event surface, including an audio item that was
      // generated fully but interrupted locally during playout.
      const rt = agent.getActivityOrThrow().realtimeLLMSession;
      for (const [id, content, interrupted] of [
        ['interrupted', item.content, true], ['text-only', [{ type: 'output_text', text: 'private' }], false],
      ]) {
        rt.emit('openai_server_event_received', { type: 'response.output_item.done', item: { ...item, content, id } });
        session.emit('conversation_item_added', { item: { ...item, id, interrupted, textContent: 'private' }, createdAt: 0 });
      }
      for (const privateItem of [
        { type: 'function_call', arguments: 'private request and context' },
        { type: 'function_call_output', output: 'private result or error' },
        { type: 'message', role: 'system', textContent: 'private instructions' },
        { type: 'message', role: 'user', textContent: 'private tool input' },
      ]) session.emit('conversation_item_added', { item: privateItem, createdAt: 0 });
      assert.deepEqual(rows, [['Caller', 'hello'], ['Catbot', 'good morning']]);
      const read = Promise.withResolvers();
      session.on('conversation_item_added', ({ item }) => { if (item.id === 'readout') read.resolve(); });
      silenceOffset += 13000;
      startWatches();
      await read.promise;
      assert.deepEqual(rows, [['Caller', 'hello'], ['Catbot', 'good morning'], ['Compiler', 'I finished the requested work.']]);
    } finally {
      stopWatches();
      await session.close();
    }
  });
