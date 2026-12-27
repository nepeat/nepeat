import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { DOTS_PER_MM, LABEL_LENGTHS, PICTURE_WIDTH, type LabelLength, type LabelPair } from '../../shared/printing.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { useSaved } from '../hooks.js';
import { Choice } from '../ui.js';
import { drawLabel, labelOf, loadFonts, readPicture, type LabelContent } from './picture.js';

const LENGTH_HINTS = { 100: '', 75: ', for small bins', 42: ', code only' } as const;
const SENT = 'sent-labels';
let fallback: number[] | undefined;

/** The jobs sent from this device that may still need someone. */
export const readSent = (): number[] => {
  if (fallback) return fallback;
  try {
    const jobs: unknown = JSON.parse(localStorage.getItem(SENT) ?? '[]');
    return Array.isArray(jobs) ? jobs.filter(Number.isSafeInteger) : [];
  } catch {
    return [];
  }
};
export function saveSent(jobs: number[]) {
  try {
    localStorage.setItem(SENT, JSON.stringify(jobs));
    fallback = undefined;
  } catch {
    fallback = jobs;
  }
}

/** The length that was used last on this device. */
export function useLabelLength() {
  const [settings, save] = useSaved('label-printer', { length: 100 as number });
  const length = LABEL_LENGTHS.find((option) => option === settings.length) ?? 100;
  return [length, (next: LabelLength) => save({ length: next })] as const;
}

interface DesignProps {
  /** Undefined until it is known what the label says. */
  label: LabelContent | undefined;
  publicUrl: string | undefined;
  length: LabelLength;
  onLength: (length: LabelLength) => void;
  children?: ComponentChildren;
}

export const LengthChoice = ({ length, onLength }: Pick<DesignProps, 'length' | 'onLength'>) => (
  <Choice
    label="Length"
    value={String(length)}
    options={LABEL_LENGTHS.map((option) => [
      String(option),
      <span>
        {option} mm
        <span class="hint">{LENGTH_HINTS[option]}</span>
      </span>,
    ])}
    onChange={(next) => onLength(LABEL_LENGTHS.find((option) => String(option) === next)!)}
  />
);

/** The length of the label, and how it will look. */
export const LabelDesign = ({ label, publicUrl, length, onLength, children }: DesignProps) => (
  <>
    <LengthChoice length={length} onLength={onLength} />
    {children}
    {label && publicUrl && <LabelPicture label={label} publicUrl={publicUrl} length={length} />}
  </>
);

interface PictureProps {
  label: LabelContent;
  publicUrl: string;
  length: LabelLength;
  /** Many at once are kept smaller, because each dot takes memory. */
  scale?: number;
}

/** The label as the printer gets it. */
export function LabelPicture({ label, publicUrl, length, scale = 1 }: PictureProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { code, name, assetTag, consumable } = label;
  useEffect(() => {
    let isCurrent = true;
    void loadFonts(length).then(() => {
      if (!isCurrent) return;
      const shown = canvas.current!;
      if (scale === 1) return drawLabel(shown, label, publicUrl, length);
      const whole = document.createElement('canvas');
      drawLabel(whole, label, publicUrl, length);
      shown.getContext('2d')!.drawImage(whole, 0, 0, shown.width, shown.height);
    });
    return () => {
      isCurrent = false;
    };
  }, [code, name, assetTag, consumable?.code, consumable?.name, publicUrl, length]);
  return (
    <canvas
      ref={canvas}
      class="label-preview"
      width={length * DOTS_PER_MM * scale}
      height={PICTURE_WIDTH * scale}
      role="img"
      aria-label={`Label for ${code}${consumable ? ` and ${consumable.code}` : ''}`}
    />
  );
}

interface SendOptions {
  publicUrl: string;
  length: LabelLength;
  /** Sending the same request again after a lost answer does not make a second job. */
  request: string;
  pair?: LabelPair;
}

/** Draws the label and hands it to the computer with the printer. Returns the number of the job. */
export async function sendLabel(thing: Thing, { publicUrl, length, request, pair }: SendOptions): Promise<number> {
  const canvas = document.createElement('canvas');
  await loadFonts(length);
  drawLabel(canvas, labelOf(thing, pair), publicUrl, length);
  const { id } = await api.sendLabel({
    request, thing: pair?.bin.id ?? thing.id, consumable: pair?.consumable.id, length, picture: readPicture(canvas),
  });
  saveSent([...readSent(), id]);
  return id;
}
