import type { Readable } from 'node:stream';
import { Client, Events, GatewayIntentBits, ChannelType, Options } from 'discord.js';
import { EndBehaviorType, entersState,
  joinVoiceChannel, VoiceConnectionStatus } from '@discordjs/voice';
import Opus from 'opusscript';
import { discordCallKey } from './voice-state.js';
import { DiscordPlayback } from './playback.js';
import { ChannelTranscripts } from './channel-transcript.js';
import { LiveHandoff } from './live-handoff.js';
import { CallRoom, type Keys, type VoiceConfig, rate } from './room.js';

export async function runDiscord(keys: Keys, token: string, owner: string, channelId: string,
                                 signal: AbortSignal, config?: VoiceConfig, join = joinVoiceChannel) {
  const setting = process.env.CATBOT_CHANNEL_TRANSCRIPTS;
  const posting = !!config && (setting === 'end' || setting === 'live' || setting === 'auto-end' || setting === 'auto-live');
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates,
    ...(posting ? [GatewayIntentBits.GuildMessages] : [])],
    ...(posting && { makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 0 }) }) });
  const ready = new Promise<void>(resolve => client.once(Events.ClientReady, () => resolve()));
  let cleanup = async () => {};
  try {
    await client.login(token);
    await ready;
    const channel = await client.channels.fetch(channelId);
    if (channel?.type !== ChannelType.GuildVoice) throw new Error('configured channel is not an accessible guild voice channel');
    const guild = channel.guild;
    const handoff = posting && setting === 'auto-live' ? new LiveHandoff(guild.id, channelId, owner) : undefined;
    const transcripts = posting ? new ChannelTranscripts(guild, channelId, owner, setting, handoff) : undefined;
    const voiceState = (id: string) => guild.voiceStates.cache.get(id)?.channelId;
    const ownerSession = () => {
      const state = guild.voiceStates.cache.get(owner);
      return state?.channelId === channelId ? state.sessionId : undefined;
    };
    let activeSession: string | undefined;
    let movedAway = false;
    let expectedDeparture = false;
    let endCall: ((post?: boolean) => Promise<void>) | undefined;
    let revokeRoom: (() => void) | undefined;
    let pending: Promise<void> = Promise.resolve();
    let stopping = false;

    const reconcile = async () => {
      const botChannel = voiceState(client.user!.id);
      const sessionId = ownerSession();
      const wanted = !stopping && !signal.aborted && !movedAway && !!sessionId;
      if (activeSession && (!wanted || activeSession !== sessionId || botChannel !== channelId)) {
        await endCall?.(!stopping && !signal.aborted && !sessionId && botChannel === channelId);
        return;
      }
      // Never move or adopt a voice connection established by catbot elsewhere.
      if (activeSession || !wanted || botChannel || !sessionId) return;
      activeSession = sessionId;
      const transcript = transcripts?.beginCall();
      const codec = new Opus(rate, 1, Opus.Application.VOIP);
      const playback = new DiscordPlayback(codec);
      playback.player.on('error', fail);
      const current = () => activeSession === sessionId && ownerSession() === sessionId;
      const room = new CallRoom(keys, frame => current() ? playback.push(frame) : undefined, fail, config);
      let connection: ReturnType<typeof joinVoiceChannel> | undefined;
      let input: Readable | undefined;
      let capture: Promise<void> | undefined;
      const lifetime = new AbortController();
      revokeRoom = () => room.revoke();
      const end = async (post = false) => {
        room.revoke();
        lifetime.abort();
        activeSession = undefined;
        input?.destroy();
        playback.close();
        if (post && connection?.state.status === VoiceConnectionStatus.Ready) await transcript?.finish();
        transcripts?.release(transcript);
        if (connection && connection.state.status !== VoiceConnectionStatus.Destroyed) {
          // If another client moved the shared bot, do not send a guild-wide leave.
          expectedDeparture = voiceState(client.user!.id) === channelId;
          connection.destroy(expectedDeparture);
        }
        await capture;
        await room.close(ownerSession() !== sessionId || movedAway);
        codec.delete();
        endCall = undefined;
        revokeRoom = undefined;
      };
      endCall = end;

      try {
        if (stopping || signal.aborted || !current() || voiceState(client.user!.id)) {
          await endCall();
          return;
        }
        connection = join({ guildId: guild.id, channelId,
          adapterCreator: guild.voiceAdapterCreator, selfMute: false, selfDeaf: false });
        connection.on('error', fail);
        connection.on('stateChange', (before, after) => {
          if (before.status === VoiceConnectionStatus.Ready && after.status !== before.status) transcript?.discard();
        });
        const owned = connection;
        let recovering = false;
        connection.on(VoiceConnectionStatus.Disconnected, async () => {
          transcript?.discard();
          if (recovering || lifetime.signal.aborted) return;
          recovering = true;
          try {
            await entersState(owned, VoiceConnectionStatus.Ready,
              AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]));
          } catch {
            if (lifetime.signal.aborted) return;
            pending = pending.then(async () => {
              if (endCall !== end || owned.state.status === VoiceConnectionStatus.Ready) return;
              await end();
              await reconcile();
            }).catch(fail);
          } finally { recovering = false; }
        });
        await entersState(connection, VoiceConnectionStatus.Ready, 20000);
        if (!current()) return await endCall();
        connection.subscribe(playback.player);
        await room.open(await transcript?.start(), discordCallKey(guild.id, channelId, sessionId));
        if (!current()) return await endCall();
        input = connection.receiver.subscribe(owner, { end: { behavior: EndBehaviorType.Manual } });
        const stream = input;
        capture = (async () => {
          for await (const packet of stream) {
            if (!current() || voiceState(client.user!.id) !== channelId) continue;
            let pcm: Buffer;
            try {
              pcm = codec.decode(packet);
            } catch {
              continue; // Skip one undecodable packet rather than ending the call and the worker.
            }
            if (pcm.length) await room.capture(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2));
          }
        })().catch(error => { if (current()) fail(error); });
        console.log(config ? 'OpenAI voice ready in channel' : 'echo ready in channel', channelId);
      } catch (error) {
        await endCall?.();
        throw error;
      }
    };

    let fail!: (error: unknown) => void;
    const failure = new Promise<never>((_, reject) => {
      fail = error => { transcripts?.reset(); reject(error); };
    });
    const schedule = () => { pending = pending.then(reconcile).catch(fail); };
    const revoke = () => transcripts?.reset();
    const shutdown = () => { revokeRoom?.(); transcripts?.shutdown(); };
    if (transcripts) {
      client.on(Events.MessageCreate, message => transcripts.command(message));
      client.on(Events.ShardDisconnect, revoke);
      client.on(Events.ShardReconnecting, revoke);
      client.on(Events.GuildUnavailable, unavailable => { if (unavailable.id === guild.id) revoke(); });
      client.on(Events.GuildDelete, deleted => { if (deleted.id === guild.id) revoke(); });
      client.on(Events.ChannelDelete, deleted => { if (deleted.id === channelId) revoke(); });
      client.on(Events.ChannelUpdate, (_, updated) => {
        if (updated.id === channelId) transcripts.checkPermissions();
      });
      client.on(Events.GuildRoleUpdate, (_, role) => { if (role.guild.id === guild.id) transcripts.checkPermissions(); });
      client.on(Events.GuildRoleDelete, role => { if (role.guild.id === guild.id) transcripts.checkPermissions(); });
      client.on(Events.GuildMemberUpdate, (_, member) => {
        if (member.guild.id === guild.id && member.id === client.user!.id) transcripts.checkPermissions();
      });
    }
    signal.addEventListener('abort', shutdown, { once: true });
    client.on(Events.VoiceStateUpdate, (before, after) => {
      if (after.guild.id !== guild.id) return;
      if ((after.id === owner && activeSession && ownerSession() !== activeSession) ||
          (after.id === client.user!.id && before.channelId === channelId && after.channelId !== channelId)) {
        revokeRoom?.();
      }
      if (after.id !== client.user!.id || !expectedDeparture) {
        const replaced = after.id === owner && before.channelId === channelId && after.channelId === channelId &&
          before.sessionId !== after.sessionId;
        // endCall stays defined until this process's connection is torn down. activeSession is
        // cleared first, while a hangup transcript may still be posting from the channel.
        if (replaced) transcripts?.reset();
        transcripts?.voiceChange(after.id, before.channelId, after.channelId,
          !!endCall && voiceState(client.user!.id) === channelId);
      }
      if (after.id === owner && before.channelId !== after.channelId) movedAway = false;
      if (after.id === client.user!.id && before.channelId === channelId && after.channelId !== channelId) {
        movedAway = !expectedDeparture;
        expectedDeparture = false;
      }
      if (after.id === owner || after.id === client.user!.id) schedule();
    });
    cleanup = async () => {
      stopping = true;
      revoke();
      signal.removeEventListener('abort', shutdown);
      await pending;
      await endCall?.();
    };
    console.log('waiting for controller in channel', channelId);
    schedule();
    await Promise.race([failure, new Promise<void>(resolve => {
      if (signal.aborted) resolve();
      else signal.addEventListener('abort', () => resolve(), { once: true });
    })]);
  } finally {
    await cleanup();
    await client.destroy();
  }
}
