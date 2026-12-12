import { readFileSync } from 'node:fs';
import { ReadableStream } from 'node:stream/web';
import { AudioFrame } from '@livekit/rtc-node';

// One complete, softly voiced "hmm" from Marin.
// Raw mono s16le at 24 kHz, with a fade at each end.
const hum = readFileSync(new URL('../audio/thinking-s16le.pcm', import.meta.url));

const mmhm = readFileSync(new URL('../audio/mmhm-s16le.pcm', import.meta.url));

export function thinkingAudio(cue: 'hmm' | 'mmhm' = 'hmm') {
  const recording = cue === 'hmm' ? hum : mmhm;
  const data = Int16Array.from({ length: recording.length / 2 }, (_, i) => recording.readInt16LE(2 * i));
  return new ReadableStream<AudioFrame>({
    start(controller) {
      for (let offset = 0; offset < data.length; offset += 480) {
        // rtc-node passes the base address of each frame's buffer to native code.
        const samples = data.slice(offset, offset + 480);
        controller.enqueue(new AudioFrame(samples, 24000, 1, samples.length));
      }
      controller.close();
    },
  });
}

export function speechText(text: string) {
  const spoken = text.trim()
    .replace(/^(?:m+r+p+|nya+)[~!,.:\s]+(?=\S)/i, '')
    .replace(/\s+>?[:;]3\s*$/u, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\b(\d+(?:\.\d+)?)[ \t\u00a0\u202f]*(?:Gi?B|gibibytes?|gigabytes?)\b/g, (_, amount: string) =>
      amount + (Number(amount) === 1 ? ' gig' : ' gigs'))
    .replace(/\bGB\b/g, 'gigabytes');
  return spoken.trim() || text.trim();
}
