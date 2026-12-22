import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { request } from 'node:http';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { realtime } from '@livekit/agents-plugin-openai';
import sharp from 'sharp';
import WebSocket, { WebSocketServer } from 'ws';
import { openStillStage } from '../dist/still-stage.js';
import { SolSession } from '../dist/sol.js';
import { createVoiceSession } from '../dist/voice.js';

process.env.CATBOT_WORKSPACE = tmpdir();
const png = await sharp({ create: { width: 16, height: 12, channels: 3, background: 'red' } }).png().toBuffer();
function upload(socketPath, body, mime = 'image/png', size = body.length) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path: '/still', method: 'PUT', agent: false,
      headers: { 'Content-Length': size, 'Content-Type': mime } }, res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.once('error', reject);
    req.end(body);
  });
}

test('private stage fully decodes and normalizes once, then removes its socket', async () => {
  const controller = new AbortController();
  const stage = await openStillStage(controller.signal);
  const { socket } = stage.metadata;
  try {
    assert.equal((await stat(dirname(socket))).mode & 0o777, 0o700);
    assert.equal(await upload(socket, png), 204);
    assert.equal(await upload(socket, png), 400);
    const result = await sharp(await stage.take()).metadata();
    assert.deepEqual([result.format, result.width, result.height, result.exif], ['jpeg', 16, 12, undefined]);
    assert.equal(await stage.take(), undefined);
  } finally {
    controller.abort();
    await stage.close();
  }
  await assert.rejects(stat(dirname(socket)), { code: 'ENOENT' });
});

test('sandboxed helper can write one still to a workspace pipe and revocation removes it', async () => {
  for (const [bytes, valid] of [[png, true], [Buffer.from('invalid input'), false]]) {
    const controller = new AbortController();
    const stage = await openStillStage(controller.signal, tmpdir());
    const pipe = stage.metadata.pipe;
    try {
      assert.ok((await stat(pipe)).isFIFO());
      assert.equal((await stat(pipe)).mode & 0o777, 0o600);
      const writer = spawn('timeout', ['10', 'dd', 'of=' + pipe, 'conv=nocreat', 'status=none']);
      const done = once(writer, 'close');
      writer.stdin.end(bytes);
      assert.equal((await done)[0], 0);
      const image = await stage.take();
      if (valid) assert.equal((await sharp(image).metadata()).format, 'jpeg');
      else assert.equal(image, undefined);
      assert.equal(await stage.take(), undefined);
    } finally {
      controller.abort();
      await stage.close();
    }
    await assert.rejects(stat(pipe), { code: 'ENOENT' });
  }
});

test('invalid or oversized uploads never produce an attachment', async () => {
  const huge = await sharp({ create: { width: 4200, height: 2, channels: 3, background: 'blue' } }).png().toBuffer();
  const badPixels = Buffer.from(png);
  badPixels[badPixels.indexOf('IDAT') + 4] ^= 0xff;
  const animation = Buffer.concat([png.subarray(0, 33), Buffer.alloc(4), Buffer.from('acTL'), Buffer.alloc(4), png.subarray(33)]);
  for (const [bytes, mime, size, status] of [
    [badPixels, 'image/png', badPixels.length, 422],
    [animation, 'image/png', animation.length, 422],
    [png, 'image/jpeg', png.length, 422],
    [Buffer.from('file:///etc/passwd'), 'image/png', 18, 422],
    [png, 'image/png', 5_000_000, 400],
    [png.subarray(0, 24), 'image/png', 24, 422],
    [huge, 'image/png', huge.length, 422],
  ]) {
    const stage = await openStillStage(new AbortController().signal);
    try {
      assert.equal(await upload(stage.metadata.socket, bytes, mime, size), status);
      assert.equal(await stage.take(), undefined);
    } finally { await stage.close(); }
  }
});

const spoken = 'Catbot, share one image with OpenAI. Describe the red fixture.';
const fallback = 'The helper completed the lookup.';
for (const mode of ['valid', 'invalid', 'rejected', 'ack timeout', 'text', 'no consent', 'wrong caller item', 'no transcript', 'unverified model', 'late transcript', 'interrupted']) {
  test('voice turn over a local mock websocket - ' + mode, { timeout: 10000 }, async t => {
    // Only replace transport construction. Exercise the pinned AgentSession, tool
    // scheduler, OpenAI adapter, Sol prompt assembly, stage and transcript hooks.
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    t.after(() => { for (const client of server.clients) client.terminate(); server.close(); });
    const connected = once(server, 'connection');
    t.mock.method(realtime.RealtimeSession.prototype, 'createWsConn', async () => {
      const ws = new WebSocket('ws://127.0.0.1:' + server.address().port);
      await once(ws, 'open');
      return ws;
    });
    const helperFinished = Promise.withResolvers();
    const records = [];
    const order = [];
    const deleted = Promise.withResolvers();
    let attachmentStatus;
    let helperSawGrant = false;
    let stagedSocket;
    const sol = new SolSession();
    // Mock the two ACP endpoints normally backed by the persistent Codex child.
    sol.id = 'mock';
    sol.connection = { agent: { async request(method, { prompt }) {
      assert.equal(method, 'session/prompt');
      const grant = prompt.find(p => p.text.startsWith('Current private still-upload grant.'));
      if (grant) {
        helperSawGrant = true;
        assert.equal(prompt[0].text, 'Describe the red fixture.');
        stagedSocket = JSON.parse(grant.text.slice(grant.text.indexOf('{'))).socket;
        const status = await upload(stagedSocket, mode === 'invalid' ? Buffer.from('bad') : png);
        assert.equal(status, mode === 'invalid' ? 422 : 204);
        if (mode === 'interrupted') {
          send({ type: 'input_audio_buffer.speech_started', item_id: 'next', audio_start_ms: 2000 });
          await delay(80);
        }
      }
      sol.turn.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: fallback } });
      helperFinished.resolve();
      return { stopReason: 'end_turn' };
    } } };
    const { session, agent, stopWatches } = createVoiceSession({ apiKey: 'unused', model: mode === 'unverified model' ? 'custom' : 'gpt-realtime-2.1' }, sol,
      mode === 'no transcript' ? undefined : { record: (...args) => records.push(args) });
    const done = Promise.withResolvers();
    const ready = Promise.withResolvers();
    const started = session.start({ agent, record: false });
    const [ws] = await connected;
    let lastId;
    function send(event) { ws.send(JSON.stringify({ event_id: 'mock', ...event })); }
    const response = { id: 'r1', status: 'in_progress', output: [] };
    const tool = { id: 'tool', type: 'function_call', call_id: 'call', name: 'ask_sol',
      arguments: JSON.stringify({ request: 'helper prose with /tmp/untrusted.png', ...(mode !== 'text' && { requestStill: true }) }) };
    function add(item) {
      send({ type: 'conversation.item.added', previous_item_id: lastId, item });
      lastId = item.id;
    }
    ws.on('message', raw => {
      const ev = JSON.parse(raw);
      if (ev.type === 'session.update') ready.resolve();
      if (ev.type === 'conversation.item.create') {
        const image = ev.item.content?.find(part => part.type === 'input_image');
        if (image) {
          order.push('image');
          assert.equal(ev.item.role, 'user');
          assert.ok(image.image_url.startsWith('data:image/jpeg;base64,'));
          if (mode === 'ack timeout') return;
          if (mode === 'rejected') {
            send({ type: 'error', error: { type: 'invalid_request_error', code: 'invalid_value',
              event_id: ev.event_id, message: 'rejected synthetic image' } });
            return;
          }
          // Hold the image ack to catch a premature tool output or reply.
          setTimeout(() => { order.push('ack'); add(ev.item); }, 30);
          return;
        }
        if (ev.item.type === 'function_call_output') {
          order.push('output');
          const output = JSON.parse(ev.item.output);
          assert.equal(output.reply, fallback);
          attachmentStatus = output.image;
          setTimeout(() => { order.push('output ack'); add(ev.item); }, 20);
          return;
        }
        add(ev.item);
      } else if (ev.type === 'response.create') {
        order.push('reply');
        const next = { id: 'r2', status: 'in_progress', output: [], metadata: ev.response.metadata };
        send({ type: 'response.created', response: next });
        send({ type: 'response.done', response: { ...next, status: 'completed' } });
        done.resolve();
      } else if (ev.type === 'conversation.item.delete') {
        send({ type: 'conversation.item.deleted', item_id: ev.item_id });
        if (ev.item_id.startsWith('cbimg_')) deleted.resolve();
      }
    });
    try {
      send({ type: 'session.created', session: {} });
      await started;
      await ready.promise;
      send({ type: 'input_audio_buffer.speech_started', item_id: 'caller', audio_start_ms: 0 });
      send({ type: 'input_audio_buffer.speech_stopped', item_id: 'caller', audio_end_ms: 1000 });
      add({ id: 'caller', type: 'message', role: 'user', content: [{ type: 'input_audio' }] });
      const transcribe = () => send({ type: 'conversation.item.input_audio_transcription.completed',
        item_id: mode === 'wrong caller item' ? 'old' : 'caller',
        content_index: 0, transcript: mode === 'no consent' || mode === 'text' ? 'Ask Sol for a lookup.' : spoken });
      if (mode === 'late transcript') setTimeout(transcribe, 40);
      else transcribe();
      send({ type: 'response.created', response });
      send({ type: 'response.output_item.added', response_id: response.id, output_index: 0, item: tool });
      add(tool);
      send({ type: 'response.output_item.done', response_id: response.id, output_index: 0, item: tool });
      send({ type: 'response.done', response: { ...response, status: 'completed', output: [tool] } });
      if (mode === 'interrupted') {
        await helperFinished.promise;
        await delay(50);
        assert.equal(order.includes('image'), false);
      } else {
        const timeout = AbortSignal.timeout(4500);
        await Promise.race([done.promise, once(timeout, 'abort').then(() => { throw new Error('missing reply: ' + order.join(',')); })]);
        const attached = mode === 'valid' || mode === 'late transcript';
        const imageEvents = attached ? ['image', 'ack'] : ['rejected', 'ack timeout'].includes(mode) ? ['image'] : [];
        assert.deepEqual(order, [...imageEvents, 'output', 'output ack', 'reply']);
        assert.equal(attachmentStatus, attached ? 'attached' : mode === 'text' ? undefined : 'unavailable');
        if (attached || mode === 'ack timeout') await deleted.promise;
      }
      assert.equal(helperSawGrant, !['text', 'no consent', 'wrong caller item', 'no transcript', 'unverified model'].includes(mode));
      if (stagedSocket) await assert.rejects(stat(stagedSocket), { code: 'ENOENT' });
      assert.doesNotMatch(JSON.stringify(records), /data:image|base64|catbot-still-|\/9j\//);
    } finally {
      stopWatches();
      await session.close();
    }
  });
}

test('encoded image pasted in helper prose stays out of final and progress text', async () => {
  const { SolTurn } = await import('../dist/progress.js');
  const notes = [];
  const turn = new SolTurn(note => notes.push(note));
  const pasted = 'data:image/png;base64,' + png.toString('base64');
  turn.update({ sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: '<voice-progress>' + pasted + '</voice-progress>' + pasted } });
  assert.ok(notes.length);
  assert.ok(turn.text);
  assert.doesNotMatch(JSON.stringify([notes, turn.text]), /data:image|iVBORw0KGgo/);
});
