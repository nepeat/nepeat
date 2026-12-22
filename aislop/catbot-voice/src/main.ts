import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { dispose } from '@livekit/rtc-node';
import { VoiceDriver } from './voice-driver.js';
import { runDiscord } from './discord.js';
import { SolSession } from './sol.js';
import { CallRoom, type Keys, rate, url } from './room.js';

function required(name: string, format: RegExp): string {
  const value = process.env[name];
  if (!value || !format.test(value)) throw new Error('missing or invalid ' + name + ' in .env');
  return value;
}

async function smoke(keys: Keys, signal: AbortSignal) {
  let heard = 0;
  let failure: unknown;
  const room = new CallRoom(keys, frame => {
    // Measure the injected 440 Hz tone so silence and codec noise cannot pass.
    let sin = 0, cos = 0;
    for (let i = 0; i < frame.data.length; i++) {
      const phase = 2 * Math.PI * 440 * i / rate;
      sin += frame.data[i] * Math.sin(phase);
      cos += frame.data[i] * Math.cos(phase);
    }
    if (Math.hypot(sin, cos) / frame.data.length > 500) heard++;
    else heard = 0;
  }, error => { failure = error; });
  try {
    await room.open();
    for (let n = 0; n < 400 && heard < 50; n++) {
      signal.throwIfAborted();
      if (failure) throw failure;
      // Model a decoded Discord packet sharing its backing buffer with other data.
      const pool = new Int16Array(1920);
      const packet = pool.subarray(960);
      for (let i = 0; i < packet.length; i++) {
        const phase = 2 * Math.PI * (n * 960 + i) / rate;
        pool[i] = Math.round(9000 * Math.sin(880 * phase));
        packet[i] = Math.round(9000 * Math.sin(440 * phase));
      }
      await room.capture(packet);
      await delay(20);
    }
    if (heard < 50) throw new Error('pooled 440 Hz packet did not return continuously through LiveKit');
    console.log('passed: 50 consecutive 440 Hz frames returned from a nonzero buffer offset');
  } finally {
    await room.close();
  }
}

async function main() {
  const mode = process.argv[2] ?? 'discord';
  if (mode === 'watch') {
    const { watchWork } = await import('./work-monitor.js');
    return watchWork(required('DISCORD_CONTROLLER_ID', /^\d{17,20}$/));
  }
  if (!['discord', 'smoke'].includes(mode)) throw new Error('usage: catbot-voice [discord|smoke|watch]');
  const keys = { key: required('LIVEKIT_API_KEY', /^[\w-]+$/),
    secret: required('LIVEKIT_API_SECRET', /^[A-Za-z0-9_=-]{32,}$/) };
  const discord = mode === 'discord' ? {
    token: required('DISCORD_BOT_TOKEN', /^\S+$/),
    owner: required('DISCORD_CONTROLLER_ID', /^\d{17,20}$/),
    channel: required('DISCORD_VOICE_CHANNEL_ID', /^\d{17,20}$/),
  } : undefined;
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  // Discord serializes call setup. Keep Sol attached across hangups, including a turn in flight.
  let sol: VoiceDriver | undefined;
  async function getSol() {
    if (!sol) {
      const next = new VoiceDriver();
      await next.open(discord!.owner);
      sol = next;
    }
    return sol;
  }
  const voiceConfig = discord && apiKey && process.env.CATBOT_VOICE_MODE !== 'echo'
    ? { apiKey, getSol, model: process.env.OPENAI_REALTIME_MODEL || 'gpt-realtime-2.1' }
    : undefined;
  if (voiceConfig && !existsSync(SolSession.workspace())) {
    throw new Error('the workspace ' + SolSession.workspace() + ' does not exist. set CATBOT_WORKSPACE in .env');
  }
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once('SIGTERM', abort);
  process.once('SIGINT', abort);
  const config = fileURLToPath(new URL('../livekit.yaml', import.meta.url));
  const server = spawn('livekit-server', ['--config', config], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { PATH: process.env.PATH, LIVEKIT_KEYS: keys.key + ': ' + keys.secret },
  });
  const closed = once(server, 'close');
  const serve = async () => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (stop.signal.aborted) return;
      const response = await fetch(url.replace('ws:', 'http:'), { signal: AbortSignal.timeout(500) })
        .catch(() => undefined);
      if (response?.ok) {
        if (discord) await runDiscord(keys, discord.token, discord.owner, discord.channel, stop.signal, voiceConfig);
        else await smoke(keys, stop.signal);
        return;
      }
      await delay(100);
    }
    throw new Error('local LiveKit did not become ready');
  };
  try {
    await Promise.race([serve(), closed.then(() => { throw new Error('local LiveKit stopped'); })]);
  } finally {
    stop.abort();
    sol?.close();
    server.kill('SIGTERM');
    await closed;
    await dispose();
  }
}
main().catch(error => {
  console.error(error instanceof Error ? error.message : 'voice worker failed');
  process.exitCode = 1;
});
