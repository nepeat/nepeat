// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, expect, it } from 'vitest';
import { labelOf } from '../../src/client/printing/picture.js';
import { isTicked } from '../../src/client/printing/choice.js';
import { BinDrawing, SplitPicker } from '../../src/client/slots.js';
import type { Split } from '../../src/shared/slots.js';
import type { Thing } from '../../src/shared/types.js';

afterEach(() => render(null, document.body));

const controls = () => [...document.querySelectorAll('label')];
const choose = (name: string) => {
  const input = controls().find((label) => label.textContent === name)!.querySelector('input')!;
  return act(() => input.click());
};

function picker(initial: Split | null) {
  let split = initial;
  function show(next: Split | null) {
    split = next;
    render(<SplitPicker value={split} onChange={show} />, document.body);
  }
  show(initial);
  return () => split;
}

it('keeps the slot sizes when changing direction and can remove the split', async () => {
  const split = picker(null);
  await choose('Left to right');
  expect(split()).toEqual({ axis: 'across', cuts: [3] });
  await choose('⅓ + ⅔');
  await choose('Front to back');
  expect(split()).toEqual({ axis: 'deep', cuts: [2] });
  await choose('No split');
  expect(split()).toBeNull();
});

it('toggles the six divider positions in order, only from front to back', async () => {
  const split = picker({ axis: 'deep', cuts: [3] });
  await act(() => document.querySelector('button')!.click());
  await choose('Sevenths');
  expect(split()).toEqual({ axis: 'deep', steps: 7, cuts: [1, 2, 3, 4, 5, 6] });
  await choose('2');
  await choose('4');
  await choose('2');
  expect(split()).toEqual({ axis: 'deep', steps: 7, cuts: [1, 2, 3, 5, 6] });
  await choose('Left to right');
  expect(split()).toEqual({ axis: 'across', cuts: [3] });
  expect(controls().some((label) => label.textContent === 'Sevenths')).toBe(false);
});

const thing = (code: string, name: string, extra: Partial<Thing> = {}) =>
  ({ code, name, id: code.slice(4).padEnd(26, 'z'), ...extra }) as Thing;

it('leaves a slot unticked and puts the bin on its label when requested', () => {
  const bin = thing('bin-k7f3qx', 'Parts');
  const slot = thing('bin-h2ge7r', 'Small', { type: 'bin', tier: null, slot: 'Left', path: [bin] });
  expect(isTicked({}, slot)).toBe(false);
  expect(labelOf(slot)).toMatchObject({ code: slot.code, name: 'Parts\nSmall' });
});

it('draws the map of a slot on a shared label only when the label is for that slot', () => {
  const bin = thing('bin-k7f3qx', 'Parts', { split: { axis: 'across', cuts: [3] } });
  const slot = thing('bin-h2ge7r', 'Small', { type: 'bin', tier: null, slot: 'Left', path: [bin] });
  const clips = thing('itm-r3gt9x', 'Clips', { type: 'consumable', path: [bin, slot] });
  const tote = thing('bin-t8bnc3', 'Tote', { type: 'bin', tier: null });
  expect(labelOf(clips, { bin: slot, consumable: clips }).slotMap).toMatchObject({ position: 'Left', bin: 'Parts' });
  const beforeItMoved = labelOf(clips, { bin: tote, consumable: clips });
  expect(beforeItMoved).toMatchObject({ code: tote.code, name: 'Tote', consumable: { code: clips.code } });
  expect(beforeItMoved.slotMap).toBeUndefined();
});

it('puts the front at the bottom, even after renaming, and shows the marked thing in its slot', () => {
  const bin = thing('bin-k7f3qx', 'Parts', { split: { axis: 'deep', cuts: [2] } });
  const front = thing('bin-h2ge7r', 'Small', { slot: 'Front' });
  const back = thing('bin-t8bnc3', 'Large', { slot: 'Back' });
  const loose = thing('itm-d7f3qx', 'Tape', { parent: bin.id });
  const screws = thing('itm-r3gt9x', 'Screws', { parent: front.id });
  const nuts = thing('itm-a2th7y', 'Nuts', { parent: front.id });
  render(<BinDrawing bin={bin} contents={[front, loose, back]} inside={[screws, nuts]} marked={nuts.code} />, document.body);
  const plan = document.querySelector<HTMLElement>('[role="group"]')!;
  expect(plan.getAttribute('aria-label')).toContain('front at the bottom');
  expect(plan.textContent).not.toContain('Front');
  expect(plan.style.gridTemplateRows).toMatch(/4fr.*2fr/);
  const links = [...plan.querySelectorAll('a')];
  expect(links.map((link) => link.getAttribute('href'))).toEqual([`/${back.code}?in=${bin.code}`, `/${front.code}?in=${bin.code}`]);
  expect(links[0]!.textContent).toContain('Empty');
  expect(links[1]!.textContent).toMatch(/Small.*Nuts.*\+1/);
  expect(links[1]!.getAttribute('aria-current')).toBe('location');
  expect(plan.textContent).not.toContain('Tape');
});
