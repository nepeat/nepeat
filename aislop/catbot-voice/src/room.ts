import type { CallMemory } from './voice-state.js';
import { Transcript } from './transcript.js';
import type { CallTranscript } from './channel-transcript.js';
import type { VoiceDriver } from './voice-driver.js';
import type { voice } from '@livekit/agents';
import { randomUUID } from 'node:crypto';
import { AudioFrame, AudioSource, AudioStream, LocalAudioTrack, Room, RoomEvent,
  TrackKind, TrackPublishOptions, TrackSource } from '@livekit/rtc-node';
import { AccessToken } from 'livekit-server-sdk';

export const rate = 48000;
export const url = 'ws://127.0.0.1:17880';

export interface Keys {
  key: string;
  secret: string;
}

export interface VoiceConfig { apiKey: string; model: string; getSol: () => Promise<VoiceDriver> }

export class CallRoom {
  private name = 'catbot-' + randomUUID();
  private bridge = new Room();
  private worker = new Room();
  private session?: voice.AgentSession;
  private transcript?: Transcript;
  private memory?: CallMemory;
  private observeMic?: (samples: Int16Array, rate: number) => void;
  private stopWatches?: () => void;
  private microphone = new AudioSource(rate, 1, 100);
  private speaker = new AudioSource(rate, 1, 100);
  private tracks: LocalAudioTrack[] = [];
  private readers = new Set<ReturnType<AudioStream['getReader']>>();
  private closed = false;
  private revoked = false;

  constructor(private keys: Keys, private playback: (frame: AudioFrame) => void | Promise<void>,
              private failed: (error: unknown) => void, private config?: VoiceConfig) {}

  private async connect(room: Room, identity: string) {
    const token = new AccessToken(this.keys.key, this.keys.secret, { identity, ttl: '10m' });
    token.addGrant({ roomJoin: true, room: this.name, canPublish: true, canSubscribe: true });
    await room.connect(url, await token.toJwt(), { autoSubscribe: true, dynacast: false });
  }

  private receive(room: Room, peer: string, capture: (frame: AudioFrame) => void | Promise<void>) {
    room.on(RoomEvent.Disconnected, () => {
      if (!this.closed) this.failed(new Error('lost local LiveKit participant'));
    });
    room.on(RoomEvent.TrackSubscribed, (track, _, participant) => {
      if (track.kind !== TrackKind.KIND_AUDIO || participant.identity !== peer) return;
      const reader = new AudioStream(track, { sampleRate: rate, numChannels: 1, frameSizeMs: 20 }).getReader();
      this.readers.add(reader);
      const pump = async () => {
        try {
          while (!this.closed) {
            const { done, value } = await reader.read();
            if (done) break;
            await capture(value);
          }
        } finally {
          this.readers.delete(reader);
          reader.releaseLock();
        }
      };
      void pump().catch(error => { if (!this.closed) this.failed(error); });
    });
  }

  async open(channelTranscript?: CallTranscript, callKey?: string) {
    this.receive(this.bridge, 'worker', this.playback);
    await this.connect(this.bridge, 'bridge');
    await this.connect(this.worker, 'worker');
    const publish = async (room: Room, name: string, source: AudioSource) => {
      const track = LocalAudioTrack.createAudioTrack(name, source);
      this.tracks.push(track);
      await room.localParticipant!.publishTrack(track,
        new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }));
    };
    if (this.config) {
      await publish(this.bridge, 'discord-mic', this.microphone);
      const { createVoiceSession, closeEvent } = await import('./voice.js');
      const sol = await this.config.getSol();
      if (process.env.CATBOT_TRANSCRIPTS !== '0') this.transcript = await Transcript.open(sol.transcriptDirectory);
      if (callKey) this.memory = sol.state?.beginCall(callKey);
      if (this.revoked) return;
      const { agent, session, observeMic, startWatches, stopWatches } =
        createVoiceSession(this.config, sol, this.transcript, channelTranscript, this.memory);
      this.session = session;
      this.stopWatches = stopWatches;
      session.on(closeEvent, event => {
        if (!this.closed && event.error) this.failed(new Error('OpenAI realtime session failed'));
      });
      await session.start({ room: this.worker, agent, record: false,
        inputOptions: { participantIdentity: 'bridge', textEnabled: false },
        outputOptions: { transcriptionEnabled: false } });
      if (this.revoked) return;
      this.observeMic = observeMic;
      startWatches();
    } else {
      this.receive(this.worker, 'bridge', frame => this.speaker.captureFrame(frame));
      await publish(this.bridge, 'discord-mic', this.microphone);
      await publish(this.worker, 'echo', this.speaker);
    }
  }

  async capture(samples: Int16Array) {
    // rtc-node 1.2.3 takes its native pointer from data.buffer, ignoring byteOffset.
    // Discord's Opus decoder returns pooled buffers, so isolate the current packet.
    this.observeMic?.(samples, rate);
    const pcm = samples.byteOffset === 0 ? samples : samples.slice();
    await this.microphone.captureFrame(new AudioFrame(pcm, rate, 1, pcm.length));
  }

  revoke() {
    this.revoked = true;
    this.observeMic = undefined;
    this.stopWatches?.();
  }

  async close(forgetDialogue = false) {
    this.closed = true;
    this.revoke();
    if (forgetDialogue) this.memory?.forget();
    try {
      await this.session?.close();
    } finally {
      await this.transcript?.close();
    }
    await Promise.allSettled([...this.readers].map(reader => reader.cancel()));
    await Promise.allSettled([this.bridge.disconnect(), this.worker.disconnect()]);
    await Promise.allSettled(this.tracks.map(track => track.close(false)));
    await Promise.allSettled([this.microphone.close(), this.speaker.close()]);
  }
}
