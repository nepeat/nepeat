// Discord may stop sending packets as soon as the caller goes quiet. Use elapsed
// time for the end of the sound, and PCM duration for the amount actually heard.
export class ShortSound {
  private timer?: NodeJS.Timeout;
  private duration = 0;
  private claimed = false;
  private ignoreUntil = 0;

  private clip: Buffer[] = [];
  private clipSamples = 0;

  constructor(private readonly onSound: (pcm24k: Buffer) => void) {}

  capture(samples: Int16Array, rate: number, listening: boolean) {
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    if (!samples.length) return;
    const audible = energy >= samples.length * 500 ** 2;
    if (!audible && !this.timer) return;

    // Discord supplies mono 48 kHz PCM. Preserve pauses and copy pooled input
    // before returning it to the decoder. Realtime takes little-endian 24 kHz.
    if (!this.claimed && listening && this.clipSamples < 24000 * 4) {
      const count = Math.floor(samples.length / 2);
      const pcm = Buffer.allocUnsafe(count * 2);
      for (let i = 0; i < count; i++) {
        pcm.writeInt16LE((samples[2 * i] + samples[2 * i + 1]) >> 1, i * 2);
      }
      this.clip.push(pcm);
      this.clipSamples += count;
    }
    if (!audible) return;

    this.duration += samples.length * 1000 / rate;
    if (!listening || performance.now() < this.ignoreUntil) this.claimed = true;
    if (this.timer) this.timer.refresh();
    else this.timer = setTimeout(() => {
      const respond = !this.claimed && this.duration >= 180 && this.duration <= 1800;
      const pcm = respond ? Buffer.concat(this.clip) : undefined;
      this.close();
      if (pcm?.length) this.onSound(pcm);
    }, 1400);
  }

  serverHeardSpeech() {
    this.ignoreUntil = performance.now() + 350;
    if (this.timer) this.claimed = true;
  }

  close() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.duration = 0;
    this.clip = [];
    this.clipSamples = 0;
    this.claimed = false;
  }
}
