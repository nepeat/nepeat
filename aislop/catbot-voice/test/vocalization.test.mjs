import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ShortSound } from '../dist/vocalization.js';

test('only retries a short audible burst that server VAD missed', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const sound = new ShortSound(pcm => {
    calls++;
    assert.equal(pcm.length, 20 * 480 * 2);
    assert.equal(pcm.readInt16LE(0), 2000);
  });
  const frame = new Int16Array(960).fill(2000);
  const feed = (frames, listening = true) => {
    for (let i = 0; i < frames; i++) sound.capture(frame, 48000, listening);
  };
  sound.capture(new Int16Array(960), 48000, true);
  feed(3);
  t.mock.timers.tick(2000);
  assert.equal(calls, 0);
  feed(20);
  t.mock.timers.tick(1399);
  assert.equal(calls, 0);
  t.mock.timers.tick(1);
  assert.equal(calls, 1);
  feed(100);
  t.mock.timers.tick(2000);
  feed(20, false);
  t.mock.timers.tick(2000);
  feed(20);
  sound.serverHeardSpeech();
  t.mock.timers.tick(2000);
  assert.equal(calls, 1);
  feed(20);
  sound.close();
  t.mock.timers.tick(2000);
  assert.equal(calls, 1);
});
