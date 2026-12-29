type Sound = 'meow' | 'munch' | 'sulk' | 'win';

export function play(audio: AudioContext, sound: Sound) {
  const note = (delay: number, length: number, pitch: number[], type: OscillatorType = 'sine') => {
    const start = audio.currentTime + delay;
    const voice = audio.createOscillator();
    const volume = audio.createGain();
    voice.type = type;
    voice.frequency.setValueCurveAtTime(pitch, start, length);
    volume.gain.setValueCurveAtTime([0, 0.055, 0.045, 0.025, 0], start, length);
    voice.connect(volume).connect(audio.destination);
    voice.start(start);
    voice.stop(start + length);
  };
  if (sound === 'win') {
    note(0, 0.17, [650, 675]);
    note(0.1, 0.22, [880, 900]);
    note(0.21, 0.32, [1340, 1350]);
  } else if (sound === 'munch') {
    note(0, 0.09, [410, 145, 80], 'triangle');
    note(0.13, 0.11, [360, 120, 70], 'triangle');
  } else {
    const pitch = sound === 'sulk' ? [390, 410, 305, 185, 150] : [380, 710, 740, 530, 470];
    note(0, 0.39, pitch, 'triangle');
    note(0.01, 0.32, pitch.map((n) => n * 2));
  }
}
