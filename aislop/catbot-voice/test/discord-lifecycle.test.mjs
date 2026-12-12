import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { ChannelType, Client, Events, MessageType } from 'discord.js';
import { dispose } from '@livekit/rtc-node';
import { VoiceConnectionStatus as Status } from '@discordjs/voice';
import { CallTranscript } from '../dist/channel-transcript.js';
import { runDiscord } from '../dist/discord.js';
import { CallRoom } from '../dist/room.js';

async function until(check) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await delay(25);
  }
  assert.fail('timed out waiting for voice event');
}

test('discord events revoke grants immediately, preserve transcript off and replace only a lost transport', async t => {
  const old = process.env.CATBOT_CHANNEL_TRANSCRIPTS;
  process.env.CATBOT_CHANNEL_TRANSCRIPTS = 'auto-live';
  t.after(async () => {
    if (old === undefined) delete process.env.CATBOT_CHANNEL_TRANSCRIPTS;
    else process.env.CATBOT_CHANNEL_TRANSCRIPTS = old;
    await dispose();
  });
  let client;
  const cache = new Map();
  const guild = { id: 'guild', available: true, voiceStates: { cache } };
  t.mock.method(Client.prototype, 'login', async function () {
    client = this;
    guild.client = client;
    client.user = { id: 'bot' };
    t.mock.method(client, 'isReady', () => true);
    t.mock.method(client.channels, 'fetch', async () => ({ type: ChannelType.GuildVoice, guild }));
    client.emit(Events.ClientReady, client);
  });
  t.mock.method(Client.prototype, 'destroy', async () => {});
  const calls = [];
  const transports = [];
  const flush = Promise.withResolvers();
  let finishing = false;
  t.mock.method(CallTranscript.prototype, 'start', async function () { return this; });
  t.mock.method(CallTranscript.prototype, 'finish', async () => { finishing = true; await flush.promise; });
  t.mock.method(CallRoom.prototype, 'open', async function (transcript) {
    const grant = new AbortController();
    this.stopWatches = () => grant.abort();
    calls.push({ transcript, grant });
  });
  function move(id, channelId, sessionId) {
    const before = cache.get(id) ?? { id, guild, channelId: null, sessionId: null };
    const after = { id, guild, channelId, sessionId };
    cache.set(id, after);
    client.emit(Events.VoiceStateUpdate, before, after);
  }
  function join() {
    const conn = new EventEmitter();
    conn.state = { status: Status.Ready };
    conn.subscribe = () => {};
    conn.receiver = { subscribe: () => new PassThrough() };
    conn.transition = status => {
      const before = conn.state;
      conn.state = { status };
      conn.emit('stateChange', before, conn.state);
      conn.emit(status, before, conn.state);
    };
    conn.destroy = leave => {
      conn.transition(Status.Destroyed);
      if (leave) move('bot', null, null);
    };
    transports.push(conn);
    move('bot', 'voice', 'bot-session');
    return conn;
  }
  const stop = new AbortController();
  const run = runDiscord({}, 'unused', 'owner', 'voice', stop.signal, {}, join);
  try {
    await until(() => client?.listenerCount(Events.VoiceStateUpdate));
    move('owner', 'voice', 'one');
    await until(() => calls.length === 1);
    assert.ok(calls[0].transcript);
    client.emit(Events.MessageCreate, { guildId: guild.id, channelId: 'voice', type: MessageType.Default,
      author: { id: 'owner', bot: false }, content: '<@bot> transcript off' });
    move('owner', 'voice', 'two');
    assert.ok(calls[0].grant.signal.aborted);
    await until(() => calls.length === 2);
    assert.equal(calls[1].transcript, undefined);

    transports[1].transition(Status.Disconnected);
    transports[1].transition(Status.Ready);
    await delay(25);
    assert.equal(calls.length, 2);
    transports[1].transition(Status.Disconnected);
    await until(() => calls.length === 3);
    assert.equal(transports[1].state.status, Status.Destroyed);
    assert.equal(calls[2].transcript, undefined);

    move('owner', null, null);
    await until(() => !cache.get('bot').channelId);
    move('owner', 'voice', 'three');
    await until(() => calls.length === 4);
    assert.ok(calls[3].transcript);
    move('owner', null, null);
    assert.ok(calls[3].grant.signal.aborted);
    await until(() => finishing);
    assert.equal(transports[3].state.status, Status.Ready);
    flush.resolve();
    await until(() => transports[3].state.status === Status.Destroyed);
  } finally {
    flush.resolve();
    stop.abort();
    await run;
  }
});
