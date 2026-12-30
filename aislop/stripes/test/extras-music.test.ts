import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BEEPER_VOLUME, SOUNDS, TUNES, borrow, decodeTune, encodeTune, perform, ruleFor, sound, tuneSteps } from '../src/extras/beeper.js';
import { countdown, lightSteps, lit, morse, police, toMorse } from '../src/extras/lights.js';
import type { Attribute, Led, Scanner } from '../src/protocol/types.js';

describe('tunes', () => {
  it('has one sound for each value', () => {
    expect(SOUNDS.map(one => one.value)).toEqual([...Array(27).keys()]);
  });

  it('goes into an address and back', () => {
    const tune = { tempo: 240, steps: [0, null, 26, 10] };
    expect(encodeTune(tune)).toBe('240.0-qa');
    expect(decodeTune('240.0-qa')).toEqual(tune);
    expect(decodeTune('240.z')).toBeUndefined();
    expect(decodeTune('fast')).toBeUndefined();
    for (const one of TUNES) expect(one.steps.length).toBeGreaterThan(0);
  });

  it('never steps faster than a sound lasts', () => {
    expect(tuneSteps({ tempo: 600, steps: [14, null] }).map(step => step.ms)).toEqual([1500, 100]);
  });

  it('picks the first rule that matches', () => {
    const rules = [{ by: 'starts', match: '', sound: 1 }, { by: 'starts', match: '978', sound: 2 }, { by: 'type', match: '28', sound: 3 }] as const;
    expect(ruleFor([...rules], { codeType: 28, text: '9780000000002' })?.sound).toBe(2);
    expect(ruleFor([...rules], { codeType: 28, text: 'x' })?.sound).toBe(3);
    expect(ruleFor([...rules], { codeType: 3, text: 'x' })).toBeUndefined();
  });
});

describe('playing', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const slow = (trip: number, sent: number[], stopAfter = Infinity, control = new AbortController()) => ({
    control,
    send: (value: number) => {
      sent.push(Date.now());
      if (sent.length >= stopAfter) control.abort();
      return new Promise<void>(resolve => setTimeout(resolve, trip + value));
    },
  });

  it('sends half a round trip early', async () => {
    const sent: number[] = [];
    const { send, control } = slow(100, sent);
    const start = Date.now();
    const done = perform([0, 1, 2].map(mark => ({ value: 0, ms: 500, mark })), { send, signal: control.signal });
    await vi.runAllTimersAsync();
    await done;
    expect(sent.map(at => at - start)).toEqual([0, 450, 950]);
  });

  it('waits for answers that are slower than the beat', async () => {
    const sent: number[] = [];
    const { send, control } = slow(700, sent);
    const done = perform([0, 1, 2].map(mark => ({ value: 0, ms: 100, mark })), { send, signal: control.signal });
    await vi.runAllTimersAsync();
    await done;
    expect(sent.map(at => at - sent[0]!)).toEqual([0, 700, 1400]);
  });

  it('stops a loop', async () => {
    const sent: number[] = [];
    const { send, control } = slow(10, sent, 5);
    const done = perform([{ value: 0, ms: 100, mark: 0 }], { send, signal: control.signal, loop: () => true });
    await vi.runAllTimersAsync();
    await done;
    expect(sent).toHaveLength(5);
  });

  it('sends one value at a time', async () => {
    let open = 0;
    let most = 0;
    const scanner = { action: () => new Promise<void>(resolve => { most = Math.max(most, ++open); setTimeout(() => { open--; resolve(); }, 50); }) } as unknown as Scanner;
    const all = Promise.all([sound(scanner, 0), sound(scanner, 1), sound(scanner, 2)]);
    await vi.runAllTimersAsync();
    await all;
    expect(most).toBe(1);
  });
});

it('puts a borrowed setting back after its last user, without storing', async () => {
  let value = 1;
  const stored: boolean[] = [];
  const scanner = {
    getAttributes: async () => new Map<number, Attribute>([[BEEPER_VOLUME, { id: BEEPER_VOLUME, type: 'B', value }]]),
    setAttribute: async (attribute: Attribute, store: boolean) => { value = attribute.value as number; stored.push(store); },
  } as unknown as Scanner;
  const first = await borrow(scanner, BEEPER_VOLUME, 0);
  const second = await borrow(scanner, BEEPER_VOLUME, 2);
  await first();
  expect(value).toBe(2);
  await second();
  expect(value).toBe(1);
  expect(stored).not.toContain(true);
});

describe('lights', () => {
  const play = (values: (number | undefined)[]) => values.reduce<ReadonlySet<Led>>((on, value) => value === undefined ? on : lit(on, value), new Set());

  it('sends only changes and ends a show dark', () => {
    expect(lightSteps([{ leds: ['red'], ms: 100 }, { leds: ['red'], ms: 100 }, { leds: ['green'], ms: 100 }]))
      .toEqual([{ value: 47, ms: 100, mark: 0 }, { ms: 100, mark: 1 }, { value: 48, ms: 0, mark: 2 }, { value: 43, ms: 100, mark: 2 }]);
    for (const frames of [police(100), countdown(10), morse('hi there', 100, 'red')]) {
      expect([...play(lightSteps(frames).map(step => step.value))]).toEqual([]);
    }
  });

  it('times Morse code', () => {
    expect(toMorse('So  é S')).toBe('... --- / ...');
    expect(morse('et a', 1, 'red').map(frame => frame.ms)).toEqual([1, 3, 3, 7, 1, 1, 3, 7]);
    expect(morse('?', 1, 'red')).toEqual([]);
  });
});
