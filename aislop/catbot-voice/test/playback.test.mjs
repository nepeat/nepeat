import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AudioFrame } from '@livekit/rtc-node';
import Opus from 'opusscript';
import { DiscordPlayback } from '../dist/playback.js';

test('discord speaking clears on silent PCM and on missing frames, then resumes', async () => {
  const codec = new Opus(48000, 1, Opus.Application.VOIP);
  const playback = new DiscordPlayback(codec);
  let queued = false;
  let speaking = false;
  const changes = [];
  // Exercise the installed player's real 20 ms scheduler without sending voice to a guild.
  playback.player.subscribe({
    state: { status: 'ready' },
    prepareAudioPacket() { queued = true; },
    dispatchAudio() {
      if (queued) this.setSpeaking(true);
      queued = false;
    },
    setSpeaking(value) {
      if (speaking !== value) changes.push(value);
      speaking = value;
    },
  });
  const samples = amplitude => {
    const data = Int16Array.from({ length: 960 }, (_, i) => amplitude * Math.sin(i * Math.PI / 48));
    return new AudioFrame(data, 48000, 1, data.length);
  };
  const quiet = samples(3);
  const trill = samples(150);
  async function feed(frame, count) {
    for (let i = 0; i < count; i++) {
      playback.push(frame);
      await delay(20);
    }
  }
  try {
    await feed(quiet, 20);
    assert.deepEqual(changes, []);
    await feed(trill, 8);
    assert.equal(speaking, true);
    await feed(quiet, 40);
    assert.deepEqual(changes, [true, false]);
    await feed(trill, 4);
    await delay(700);
    assert.deepEqual(changes, [true, false, true, false]);
    await feed(trill, 4);
    playback.close();
    assert.equal(speaking, false);
    await feed(trill, 4);
    assert.equal(speaking, false);
  } finally {
    playback.close();
    codec.delete();
  }
});

test('discord plays every packet in order through an 80 ms gap and a burst', async t => {
  // Number the encoded packets so loss and inserted Discord silence are observable.
  let seq = 0;
  const p = new DiscordPlayback({ encode: () => Buffer.from([++seq]) });
  t.after(() => p.close());
  const packets = [];
  p.player.subscribe({ state: { status: 'ready' }, setSpeaking() {}, dispatchAudio() {},
    prepareAudioPacket(packet) { packets.push(packet[0]); } });
  const frame = new AudioFrame(new Int16Array(960).fill(128), 48000, 1, 960);
  for (let i = 0; i < 6; i++) await p.push(frame);
  await delay(80);
  for (let i = 0; i < 20; i++) await p.push(frame);
  await delay(650);
  assert.deepEqual(packets.slice(0, 26), Array.from({length: 26}, (_,i) => i+1));
});

test('one short hmm starts by the deadline and closing during prebuffer cancels it', async t => {
  const frame = new AudioFrame(new Int16Array(960).fill(128), 48000, 1, 960);
  for (const cancel of [false,true]) {
    const p = new DiscordPlayback({ encode: () => Buffer.from([42]) });
    t.after(() => p.close());
    const packets = [];
    p.player.subscribe({ state: { status: 'ready' }, setSpeaking() {}, dispatchAudio() {},
      prepareAudioPacket(packet) { packets.push(packet[0]); } });
    await p.push(frame);
    if (cancel) p.close();
    await delay(230);
    assert.equal(packets.filter(n => n === 42).length, cancel ? 0 : 1);
  }
});
