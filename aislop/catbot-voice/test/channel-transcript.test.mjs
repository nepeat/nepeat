import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LiveHandoff } from '../dist/live-handoff.js';
import { test } from 'node:test';
import { ChannelType, MessageFlags, MessageType, PermissionFlagsBits, PermissionsBitField, REST } from 'discord.js';
import { ChannelTranscripts } from '../dist/channel-transcript.js';

const time = Date.UTC(2026, 10, 30, 12, 34, 56);
const prefix = '[12:34:56 UTC] Main / ';
const perms = ['ViewChannel', 'Connect', 'Speak', 'SendMessages'];
function setup(setting = 'live') {
  const sent = [];
  const me = { id: 'cat', isCommunicationDisabled: () => false };
  const permissions = new PermissionsBitField(perms);
  const channel = { id: 'voice', guildId: 'guild', type: ChannelType.GuildVoice,
    permissionsFor: () => permissions, isSendable: () => true, send() {} };
  const transport = { send: async body => { sent.push(body); } };
  const rest = { post(route, { body, signal }) {
    assert.equal(route, '/channels/voice/messages');
    assert.equal(signal.aborted, false);
    return transport.send(body, signal);
  } };
  const guild = { id: 'guild', available: true, client: { user: me, isReady: () => true, rest },
    voiceStates: { cache: new Map() },
    channels: { cache: new Map([['voice', channel]]), fetch: async (id, opts) => {
      assert.equal(id, channel.id);
      assert.equal(opts.force, true);
      return channel;
    } },
    members: { me, fetch: async id => ({ id, displayName: 'Juniper', user: { username: 'june' } }), fetchMe: async opts => { assert.equal(opts.force, true); return me; } } };
  const controller = new ChannelTranscripts(guild, channel.id, 'caller', setting);
  function command(words, changes) {
    controller.command({ guildId: 'guild', channelId: 'voice', type: MessageType.Default,
      author: { id: 'caller', bot: false }, content: '<@cat> transcript ' + words, ...changes });
  }
  function move(id, dest) {
    const before = guild.voiceStates.cache.get(id)?.channelId ?? null;
    guild.voiceStates.cache.set(id, { channelId: dest, sessionId: 'voice-session' });
    controller.voiceChange(id, before, dest);
  }
  async function start(mode = 'end') {
    command('next ' + mode);
    move('caller', 'voice');
    const call = controller.beginCall();
    move('cat', 'voice');
    assert.equal(await call.start(), call);
    return call;
  }
  return { controller, guild, channel, me, permissions, command, move, start, sent, transport };
}

test('a quick rejoin rearms auto-live while the previous bot connection is still present', async () => {
  const f = setup('auto-live');
  f.move('caller', 'voice');
  const previous = f.controller.beginCall();
  f.move('cat', 'voice');
  await previous.start();

  f.move('caller', null);
  f.guild.voiceStates.cache.set('caller', { channelId: 'voice', sessionId: 'new-session' });
  f.controller.voiceChange('caller', null, 'voice', true);
  f.controller.release(previous);
  assert.equal(previous.signal.aborted, true);
  previous.record('Caller', 'stale audio', time);

  // The owned bot's expected departure is suppressed by the voice bridge.
  f.guild.voiceStates.cache.set('cat', { channelId: null });
  const next = f.controller.beginCall();
  assert.ok(next);
  f.move('cat', 'voice');
  assert.equal(await next.start(), next);
  next.record('Caller', 'new call', time);
  await turn();
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].content, /new call/);
});

test('only the controller can arm one future call in the original voice chat', async () => {
  const f = setup('end');
  for (const change of [{ guildId: 'else' }, { channelId: 'else' }, { author: { id: 'else' } },
    { author: { id: 'caller', bot: true } }, { webhookId: 'hook' }, { type: MessageType.Reply },
    { content: 'quoted: <@cat> transcript next end' }]) {
    f.command('next end', change);
    assert.equal(f.controller.beginCall(), undefined);
  }
  f.command('next live');
  assert.equal(f.controller.beginCall(), undefined);
  f.command('next end');
  f.command('off');
  assert.equal(f.controller.beginCall(), undefined);
  f.move('caller', 'voice');
  f.command('next end');
  assert.equal(f.controller.beginCall(), undefined);
  f.move('caller', null);
  const call = await f.start();
  call.record('Caller', 'one call', time);
  f.move('caller', null);
  await call.finish();
  f.controller.reset();
  f.move('cat', null);
  f.move('caller', 'voice');
  assert.equal(f.controller.beginCall(), undefined);
  assert.equal(f.sent.length, 1);
});

test('auto-end posts once at hangup on each fresh controller join without a command', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup('auto-end');
  for (const words of ['first call', 'second call']) {
    const count = f.sent.length;
    f.move('caller', 'voice');
    const call = f.controller.beginCall();
    f.move('cat', 'voice');
    assert.equal(await call.start(), call);
    assert.equal(call.readouts, false);
    call.record('Caller', words, time);
    t.mock.timers.tick(3000);
    await turn();
    assert.equal(f.sent.length, count);
    f.move('caller', null);
    await call.finish();
    await call.finish();
    assert.equal(f.sent.length, count + 1);
    assert.ok(f.sent.at(-1).content.includes(words));
    f.controller.reset();
    f.move('cat', null);
  }
});

test('auto-end skips existing calls and moves, and honors off before and during calls', async () => {
  const f = setup('auto-end');
  f.guild.voiceStates.cache.set('caller', { channelId: 'voice' }); // startup during an existing call
  assert.equal(f.controller.beginCall(), undefined);
  f.move('caller', 'other');
  f.move('caller', 'voice');
  assert.equal(f.controller.beginCall(), undefined);
  f.move('caller', null);
  f.command('off');
  f.move('caller', 'voice');
  assert.equal(f.controller.beginCall(), undefined);
  f.move('caller', null);
  f.move('caller', 'voice');
  const call = f.controller.beginCall();
  f.move('cat', 'voice');
  await call.start();
  call.record('Caller', 'discard this', time);
  f.command('off');
  f.move('caller', null);
  await call.finish();
  assert.deepEqual(f.sent, []);
});

test('auto-live posts finalized batches on a fresh join and only the unsent tail at hangup', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup('auto-live');
  assert.equal(f.controller.beginCall(), undefined);
  f.command('off');
  f.move('caller', 'voice');
  assert.equal(f.controller.beginCall(), undefined);
  f.move('caller', null);

  const endOnly = await f.start('end');
  endOnly.record('Caller', 'one end-only call', time);
  t.mock.timers.tick(2000);
  await turn();
  assert.equal(f.sent.length, 0);
  f.move('caller', null);
  await endOnly.finish();
  assert.equal(f.sent.length, 1);
  f.controller.reset();
  f.move('cat', null);

  f.move('caller', 'voice');
  const live = f.controller.beginCall();
  f.move('cat', 'voice');
  assert.equal(await live.start(), live);
  assert.equal(live.readouts, false);
  live.record('Caller', 'first', time);
  live.record('Catbot', 'second', time);
  await turn();
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[1].content, /Juniper: first\n.*Catbot: second/);
  live.record('Caller', 'last', time);
  f.move('caller', null);
  await live.finish();
  await live.finish();
  assert.equal(f.sent.length, 3);
  assert.match(f.sent[2].content, /Juniper: last/);
  assert.doesNotMatch(f.sent[2].content, /first|second/);
});

test('an explicit live choice overrides auto-end for one call without a final copy', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup('auto-end');
  f.command('off');
  const call = await f.start('live spoken');
  assert.equal(call.readouts, true);
  call.record('Caller', 'live', time);
  t.mock.timers.tick(2000);
  await turn();
  assert.equal(f.sent.length, 1);
  f.move('caller', null);
  await call.finish();
  assert.equal(f.sent.length, 1);
  f.controller.reset();
  f.move('cat', null);
  f.move('caller', 'voice');
  assert.equal(f.controller.beginCall().readouts, false);
});

test('end mode batches literal, timestamped dialogue once and rolls long Unicode lines over safely', async () => {
  const f = setup();
  const call = await f.start();
  call.record('Caller', '@everyone\n<@123> ```hello', time, 'one');
  call.record('Caller', 'duplicate', time, 'one');
  call.record('Caller', 'my password is a synthetic test value', time);
  call.record('Catbot', 'the fixture says sk-synthetic-example', time);
  const long = '😸'.repeat(2900);
  call.record('Catbot', long, time);
  await call.finish();
  assert.equal(f.sent.length, 0);
  f.move('caller', null);
  call.record('Catbot', 'too late', time);
  await Promise.all([call.finish(), call.finish()]);
  assert.ok(f.sent.length >= 4);
  const lines = f.sent.flatMap(payload => {
    assert.deepEqual(payload.allowed_mentions, { parse: [], replied_user: false });
    assert.equal(payload.enforce_nonce, true);
    assert.equal(payload.flags, MessageFlags.SuppressEmbeds);
    assert.ok(payload.content.length <= 2000 && payload.content.isWellFormed());
    assert.ok(payload.content.startsWith('```\n') && payload.content.endsWith('\n```'));
    return payload.content.slice(4, -4).split('\n');
  });
  assert.equal(lines.shift(), prefix + 'Juniper: @everyone <@123> `\u200b``hello');
  assert.equal(lines.map(line => {
    assert.ok(line.startsWith(prefix + 'Catbot: '));
    return line.slice((prefix + 'Catbot: ').length);
  }).join(''), long);
});

test('live batches are serialized across a slow send and end flushes only the pending tail', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup();
  const call = await f.start('live');
  const gate = Promise.withResolvers();
  let inflight = 0;
  f.transport.send = async payload => {
    assert.equal(inflight++, 0);
    f.sent.push(payload);
    if (f.sent.length === 1) await gate.promise;
    inflight--;
  };
  call.record('Caller', 'first', time);
  call.record('Catbot', 'second', time);
  await turn();
  assert.equal(f.sent.length, 1);
  call.record('Caller', 'third', time);
  t.mock.timers.tick(2000);
  await turn();
  assert.equal(f.sent.length, 1);
  call.record('Catbot', 'last', time);
  f.move('caller', null);
  const done = call.finish();
  gate.resolve();
  await done;
  await call.finish();
  assert.deepEqual(f.sent.map(p => p.content.slice(4, -4).split('\n')), [
    [prefix + 'Juniper: first', prefix + 'Catbot: second'],
    [prefix + 'Juniper: third', prefix + 'Catbot: last'],
  ]);
});

test('an unavailable destination at start disables only the public transcript', async () => {
  for (const change of [f => { f.guild.channels.fetch = async () => null; },
    f => { f.channel.type = ChannelType.GuildText; }, f => { f.channel.guildId = 'wrong'; },
    f => { f.channel.isSendable = () => false; }, f => { f.channel.send = undefined; },
    f => { f.me.isCommunicationDisabled = () => true; }, f => { f.guild.members.fetchMe = async () => { throw Error(); }; },
    ...perms.map(perm => f => { f.permissions.remove(PermissionFlagsBits[perm]); })]) {
    const f = setup();
    f.command('next end');
    f.move('caller', 'voice');
    const call = f.controller.beginCall();
    f.move('cat', 'voice');
    change(f);
    assert.equal(await call.start(), undefined);
    call.record('Caller', 'never send', time);
    f.move('caller', null);
    await call.finish();
    assert.deepEqual(f.sent, []);
  }
});

test('moves, leave/rejoin, permission changes, shutdown and revocation abandon pending live batches', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const revoke of [f => f.move('caller', 'other'), f => { f.move('caller', null); f.move('caller', 'voice'); },
    f => { f.move('cat', 'other'); f.move('cat', 'voice'); }, f => f.command('off'), f => f.controller.reset(),
    f => { f.permissions.remove('SendMessages'); f.controller.checkPermissions(); f.permissions.add('SendMessages'); }]) {
    const f = setup();
    const call = await f.start('live');
    call.record('Caller', 'pending', time);
    const gate = Promise.withResolvers();
    f.guild.channels.fetch = async () => gate.promise;
    t.mock.timers.tick(2000);
    await turn();
    revoke(f);
    gate.resolve(f.channel);
    await turn();
    f.move('caller', null);
    await call.finish();
    assert.deepEqual(f.sent, []);
  }
});

test('permission and send failures between chunks stop the call without retry or fallback', async () => {
  for (const failure of ['access', 'lookup', 'send', 'caller rejoined', 'bot moved']) {
    const f = setup();
    const call = await f.start('end');
    call.record('Caller', 'x'.repeat(6000), time);
    f.transport.send = async payload => {
      f.sent.push(payload);
      if (failure === 'access') f.permissions.remove('SendMessages');
      if (failure === 'lookup') f.guild.channels.fetch = async () => { throw Error('private lookup'); };
      if (failure === 'send') throw Error('private dialogue in request body');
      if (failure === 'caller rejoined') f.move('caller', 'voice');
      if (failure === 'bot moved') f.move('cat', 'other');
    };
    f.move('caller', null);
    await call.finish();
    await call.finish();
    assert.equal(f.sent.length, 1);
  }
});

test('revocation cancels a live message still queued by the Discord transport', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup();
  const call = await f.start('live');
  let queued;
  f.transport.send = async (_, signal) => {
    queued = signal;
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  };
  call.record('Caller', 'queued', time);
  t.mock.timers.tick(2000);
  await turn();
  assert.equal(queued.aborted, false);
  f.command('off');
  assert.equal(queued.aborted, true);
  await turn();
  assert.deepEqual(f.sent, []);
});

test('empty and oversized end transcripts send nothing', async () => {
  for (const text of ['  ', 's'.repeat(65536)]) {
    const f = setup();
    const call = await f.start();
    call.record('Caller', text, time);
    f.move('caller', null);
    await call.finish();
    assert.deepEqual(f.sent, []);
  }
});

test('discord.js honors Retry-After and repeats the same nonce on create, without editing or posting a final copy', async () => {
  const f = setup();
  const attempts = [];
  const rest = new REST({ offset: 0, makeRequest: async (url, options) => {
    attempts.push({ url, method: options.method, body: JSON.parse(options.body), at: performance.now() });
    const headers = { 'Content-Type': 'application/json' };
    if (attempts.length === 1) return new Response('{"retry_after":0.05,"global":false}', {
      status: 429, headers: { ...headers, 'Retry-After': '0.05' } });
    return new Response('{"id":"accepted"}', { headers });
  } }).setToken('mock');
  f.guild.client.rest = rest;
  const call = await f.start('live spoken');
  assert.equal(call.readouts, true);
  call.milestone({ id: 'same', time, project: 'Compiler', text: 'Checks passed.' });
  call.milestone({ id: 'same', time, project: 'Compiler', text: 'Checks passed.' });
  f.move('caller', null);
  await call.finish();
  await call.finish();
  assert.equal(attempts.length, 2);
  assert.ok(attempts[1].at - attempts[0].at >= 40);
  assert.deepEqual(attempts[0].body, attempts[1].body);
  assert.match(attempts[0].body.content, /^...\n\[12:34:56 UTC\] Spawned \/ Compiler: Checks passed\.\n...$/);
  assert.ok(attempts.every(a => a.method === 'POST' && a.url.endsWith('/channels/voice/messages')));
});

test('an authorized live call can hand off once across restart without a join or a dialogue replay', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'catbot-handoff-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = setup('auto-live');
  const handoff = new LiveHandoff('guild', 'voice', 'caller', dir);
  const make = () => new ChannelTranscripts(f.guild, 'voice', 'caller', 'auto-live', handoff);
  const first = make();
  f.move('caller', 'voice');
  first.voiceChange('caller', null, 'voice');
  const call = first.beginCall();
  f.move('cat', 'voice');
  await call.start();
  call.record('Caller', 'before restart', time);
  await turn();
  first.shutdown();

  const next = make();
  const resumed = next.beginCall();
  assert.equal(await resumed.start(), resumed);
  resumed.record('Caller', 'new line', time);
  await turn();
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[1].content, /Juniper: new line/);
  assert.doesNotMatch(f.sent[1].content, /before restart/);
  assert.equal(make().beginCall(), undefined);
  next.command({ guildId: 'guild', channelId: 'voice', type: MessageType.Default,
    author: { id: 'caller' }, content: '<@cat> transcript off' });
  next.shutdown();
  assert.equal(make().beginCall(), undefined);
  handoff.save('different-session', false);
  assert.equal(make().beginCall(), undefined);
  assert.equal(handoff.take('different-session'), undefined);
});

test('caller labels use safe Discord names and survive an unavailable member lookup', async () => {
  for (const [member, label] of [
    [{ id: 'caller', displayName: 'June\n\u202eMoon', user: {} }, 'June Moon'],
    [{ id: 'caller', displayName: 'sk-synthetic-example', user: { username: 'june' } }, 'june'],
    [{ id: 'unrelated', displayName: 'Wrong person' }, 'Caller'],
    [undefined, 'Caller'],
  ]) {
    const f = setup('auto-live');
    f.guild.members.fetch = async () => { if (!member) throw Error(); return member; };
    const call = await f.start('live');
    call.record('Caller', 'first line', time);
    await turn();
    assert.ok(f.sent[0].content.includes(prefix + label + ': first line'));
    call.record('Caller', 'second line', time);
    await turn();
    assert.equal(f.sent.length, 2);
    assert.ok(f.sent[1].content.includes(prefix + label + ': second line'));
  }
});
