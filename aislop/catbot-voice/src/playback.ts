import { PassThrough } from 'node:stream';
import { createAudioPlayer, createAudioResource, StreamType, type AudioResource } from '@discordjs/voice';
import type { AudioFrame } from '@livekit/rtc-node';
import type Opus from 'opusscript';

// LiveKit delivers 20 ms frames. Six packets cover an 80 ms delivery gap
// plus one scheduler tick. The deadline also starts a one-packet utterance.
const startupPackets = 6;

export class DiscordPlayback {
  readonly player = createAudioPlayer({ behaviors: { maxMissedFrames: 8 } });
  private resource?: AudioResource;
  private stream?: PassThrough;
  private startup?: NodeJS.Timeout;
  private lastAudible = -Infinity;
  private lead?: Int16Array;
  private closed = false;

  constructor(private codec: Opus) {}

  push(frame: AudioFrame): void | Promise<void> {
    if (this.closed) return;
    const samples = frame.data;
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    const audible = energy > samples.length * 32 * 32;
    const now = performance.now();
    if (audible) this.lastAudible = now;
    const needsStream = !this.resource || this.resource.ended || this.resource.silenceRemaining >= 0;
    if (!audible && (needsStream || now - this.lastAudible > 100)) {
      this.lead = samples.slice();
      return;
    }
    if (needsStream) {
      this.stream = new PassThrough({ objectMode: true, highWaterMark: startupPackets });
      this.resource = createAudioResource(this.stream, { inputType: StreamType.Opus });
      this.startup = setTimeout(() => this.start(), 120);
    }
    const stream = this.stream!;
    if (this.lead) stream.write(this.encode(this.lead));
    this.lead = undefined;
    const writable = stream.write(this.encode(samples));
    if (this.startup && stream.readableLength >= startupPackets) this.start();
    if (!writable) {
      return new Promise<void>(resolve => {
        const resume = () => {
          stream.off('drain', resume);
          stream.off('close', resume);
          resolve();
        };
        stream.once('drain', resume);
        stream.once('close', resume);
      });
    }
  }

  private start() {
    clearTimeout(this.startup);
    this.startup = undefined;
    if (!this.closed && this.resource) this.player.play(this.resource);
  }

  close() {
    this.closed = true;
    clearTimeout(this.startup);
    this.stream?.destroy();
    this.player.stop(true);
    this.lead = undefined;
  }

  private encode(samples: Int16Array) {
    const pcm = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
    return this.codec.encode(pcm, samples.length);
  }
}
