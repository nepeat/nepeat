import { ChannelType, MessageFlags, MessageType, PermissionFlagsBits, Routes, SnowflakeUtil,
  type Guild, type GuildBasedChannel, type GuildMember, type Message } from 'discord.js';
import { mayContainCredential } from './public-text.js';
import type { LiveHandoff } from './live-handoff.js';

const requiredPermissions = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect,
  PermissionFlagsBits.Speak, PermissionFlagsBits.SendMessages];
const fence = '```';
const bodyLimit = 2000 - 2 * (fence.length + 1);
type Mode = 'end' | 'live';

function sendable(channel: GuildBasedChannel | null | undefined, me: GuildMember | null) {
  if (channel?.type === ChannelType.GuildVoice && channel.isSendable() && typeof channel.send === 'function' &&
      me && !me.isCommunicationDisabled() && channel.permissionsFor(me)?.has(requiredPermissions)) return channel;
}

function* messages(rows: { prefix: string; text: string }[]) {
  let body = '';
  for (const { prefix, text } of rows) {
    let remaining = text;
    const width = bodyLimit - prefix.length;
    while (remaining) {
      let end = Math.min(width, remaining.length);
      if (end < remaining.length) {
        const space = remaining.lastIndexOf(' ', end);
        if (space > 0) end = space;
        else if (/[\uD800-\uDBFF]/.test(remaining[end - 1]!)) end--;
      }
      const line = prefix + remaining.slice(0, end);
      if (body && body.length + 1 + line.length > bodyLimit) {
        yield fence + '\n' + body + '\n' + fence;
        body = '';
      }
      body = body ? body + '\n' + line : line;
      remaining = remaining.slice(end).trimStart();
    }
  }
  if (body) yield fence + '\n' + body + '\n' + fence;
}

export class CallTranscript {
  private state: 'starting' | 'recording' | 'ended' | 'discarded' = 'starting';
  private rows: { prefix: string; text: string }[] = [];
  private size = 0;
  private queued = false;
  private callerName = 'Caller';
  private callerSession?: string | null;
  private pending = Promise.resolve();
  private seen = new Set<string>();
  private sending?: AbortController;
  private lifetime = new AbortController();
  get signal() { return this.lifetime.signal; }

  constructor(private guild: Guild, private channelId: string, private caller: string, private mode: Mode,
              readonly readouts: boolean) {}

  private async destination() {
    const [channel, me] = await Promise.all([
      this.guild.channels.fetch(this.channelId, { force: true }),
      this.guild.members.fetchMe({ force: true }),
    ]);
    if (!this.guild.available || !this.guild.client.isReady() ||
        channel?.guildId !== this.guild.id || channel.id !== this.channelId || me.id !== this.guild.client.user.id) return;
    if (this.guild.voiceStates.cache.get(me.id)?.channelId !== this.channelId) return;
    return sendable(channel, me);
  }

  async start() {
    try {
      const [channel, member] = await Promise.all([this.destination(),
        this.guild.members.fetch(this.caller).catch(() => undefined)]);
      const state = this.guild.voiceStates.cache.get(this.caller);
      if (channel && this.state === 'starting' && state?.channelId === this.channelId) {
        this.callerSession = state.sessionId;
        if (member?.id === this.caller) {
          for (const label of [member.displayName, member.user?.username]) {
            const name = label?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replaceAll('`', 'ˋ').trim();
            if (name && !mayContainCredential(name)) { this.callerName = name; break; }
          }
        }
        this.state = 'recording';
        console.info('channel transcript enabled', this.mode);
        return this;
      }
    } catch { /* a failed Discord lookup only disables the public transcript */ }
    console.warn('channel transcript unavailable at call start');
    this.discard();
  }

  record(speaker: 'Caller' | 'Catbot', words: string, time: number, id?: string | null) {
    if (mayContainCredential(words)) return;
    this.append('Main / ' + (speaker === 'Caller' ? this.callerName : speaker), words, time, id);
  }

  milestone(event: { id: string; project: string; text: string; time: number }) {
    this.append('Spawned / ' + event.project, event.text, event.time, event.id);
  }

  private append(speaker: string, words: string, time: number, id?: string | null) {
    if (this.state !== 'recording') return;
    // Keep speaker labels on separate lines and transcribed markdown literal.
    const text = words.replace(/\s+/gu, ' ').trim().replace(/`(?=``)/g, '`\u200b');
    if (!text) return;
    if (id) {
      const key = speaker + '/' + id;
      if (this.seen.has(key)) return;
      if (this.seen.size >= 8192) return this.discard();
      this.seen.add(key);
    }
    const prefix = '[' + new Date(time).toISOString().slice(11, 19) + ' UTC] ' + speaker + ': ';
    this.size += prefix.length + text.length + 1;
    if (this.size > 65536) {
      console.warn('channel transcript discarded at size limit');
      this.discard();
      return;
    }
    this.rows.push({ prefix, text });
    if (this.mode === 'live') void this.flush();
  }

  saveLiveHandoff(handoff: LiveHandoff) {
    const caller = this.guild.voiceStates.cache.get(this.caller);
    if (this.state === 'recording' && this.mode === 'live' && this.callerSession &&
        caller?.channelId === this.channelId && caller.sessionId === this.callerSession &&
        this.guild.voiceStates.cache.get(this.guild.client.user.id)?.channelId === this.channelId) {
      handoff.save(this.callerSession, this.readouts);
    }
  }

  hangup() {
    this.lifetime.abort();
    if (this.state === 'recording') this.state = 'ended';
    else this.discard();
  }

  discard() {
    this.state = 'discarded';
    this.lifetime.abort();
    this.sending?.abort();
    this.rows.length = 0;
    this.seen.clear();
  }

  private canPost() {
    const callerChannel = this.guild.voiceStates.cache.get(this.caller)?.channelId;
    if (this.state === 'ended') return callerChannel === null;
    return this.state === 'recording' && this.mode === 'live' && callerChannel === this.channelId;
  }

  private flush() {
    if (this.queued) return this.pending;
    this.queued = true;
    this.pending = this.pending.then(async () => {
      this.queued = false;
      const rows = this.rows;
      this.rows = [];
      this.size = 0;
      for (const content of messages(rows)) {
        if (!this.canPost()) return this.discard();
        const channel = await this.destination();
        // Movement or revocation can arrive while a permission lookup is pending.
        if (!channel || !this.canPost()) return this.discard();
        // channel.send does not expose an AbortSignal. A revoked call must
        // also cancel a message still waiting in discord.js's REST queue.
        this.sending = new AbortController();
        await this.guild.client.rest.post(Routes.channelMessages(channel.id), { signal: this.sending.signal,
          body: { content, allowed_mentions: { parse: [], replied_user: false }, flags: MessageFlags.SuppressEmbeds,
            nonce: SnowflakeUtil.generate().toString(), enforce_nonce: true } });
        this.sending = undefined;
      }
    }).catch(() => {
      // Discord errors may contain the original request body.
      console.warn('channel transcript delivery stopped');
      this.discard();
    });
    return this.pending;
  }

  async finish() {
    if (this.state !== 'ended') return;
    await this.flush();
    this.discard();
  }
}

// Per-call choices are process-local and bound to the configured controller.
export class ChannelTranscripts {
  private armed?: { mode: Mode; readouts: boolean } | 'skip';
  private call?: CallTranscript;

  constructor(private guild: Guild, private channelId: string, private caller: string,
              private setting: Mode | 'auto-end' | 'auto-live', private handoff?: LiveHandoff) {
    const state = guild.voiceStates.cache.get(caller);
    this.armed = handoff?.take(state?.channelId === channelId ? state.sessionId : undefined);
  }

  shutdown() {
    try {
      if (this.handoff) this.call?.saveLiveHandoff(this.handoff);
    } catch { console.warn('could not save live transcript handoff'); }
    this.reset();
  }

  private get automaticMode(): Mode | undefined {
    if (this.setting === 'auto-live') return 'live';
    if (this.setting === 'auto-end') return 'end';
  }

  command(message: Message) {
    if (message.guildId !== this.guild.id || message.channelId !== this.channelId ||
        message.type !== MessageType.Default || message.author.id !== this.caller ||
        message.author.bot || message.webhookId) return;
    const bot = this.guild.client.user.id;
    const words = message.content.trim().replace(/^<@!/, '<@');
    if (words === '<@' + bot + '> transcript off') {
      const skipNext = this.automaticMode && !this.call && !this.guild.voiceStates.cache.get(this.caller)?.channelId;
      this.reset();
      if (skipNext) this.armed = 'skip';
      return;
    }
    if (this.call || this.guild.voiceStates.cache.get(this.caller)?.channelId ||
        this.guild.voiceStates.cache.get(bot)?.channelId) return;
    const command = words.split(' ');
    const [mention, topic, next, mode, option] = command;
    if (mention !== '<@' + bot + '>' || topic !== 'transcript' || next !== 'next' ||
        !(command.length === 4 || (command.length === 5 && option === 'spoken'))) return;
    if (mode === 'end' || (mode === 'live' && this.setting !== 'end')) this.armed = { mode, readouts: !!option };
  }

  beginCall() {
    const choice = this.armed;
    this.armed = undefined;
    if (!choice || choice === 'skip') return;
    this.call = new CallTranscript(this.guild, this.channelId, this.caller, choice.mode, choice.readouts);
    return this.call;
  }

  release(call: CallTranscript | undefined) {
    if (call && this.call === call) {
      call.discard();
      this.call = undefined;
    }
  }

  voiceChange(id: string, before: string | null, after: string | null, ownsBot = false) {
    if (before === after) return;
    if (id === this.caller) {
      if (before === null && after === this.channelId) {
        this.release(this.call);
        // An observed fresh join distinguishes a new call from a worker restart
        // in the middle of one. Never adopt a bot already connected elsewhere.
        const mode = this.automaticMode;
        if (mode && this.guild.available && this.guild.client.isReady() &&
            (ownsBot || !this.guild.voiceStates.cache.get(this.guild.client.user.id)?.channelId)) {
          this.armed ??= { mode, readouts: false };
        }
        return;
      }
      this.armed = undefined;
      if (before === this.channelId && after === null) this.call?.hangup();
      else this.call?.discard();
    } else if (id === this.guild.client.user.id) {
      this.armed = undefined;
      if (before !== null || after !== this.channelId) this.call?.discard();
    }
  }

  checkPermissions() {
    if (this.call && !sendable(this.guild.channels.cache.get(this.channelId), this.guild.members.me)) this.reset();
  }

  reset() {
    this.armed = undefined;
    this.call?.discard();
    this.call = undefined;
  }
}
