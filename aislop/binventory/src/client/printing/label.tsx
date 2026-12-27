import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { DOTS_PER_MM, LABEL_LENGTHS, PICTURE_WIDTH, type LabelLength } from '../../shared/printing.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { forAccount } from '../account-storage.js';
import { useSaved } from '../hooks.js';
import { Choice, Problem } from '../ui.js';
import { drawLabel, labelOf, loadFonts, readPicture, type LabelContent, type LabelDesign as Design } from './picture.js';

const LENGTH_HINTS = { 100: '', 75: ', for small bins', 42: ', code only' } as const;
const SENT = forAccount('sent-labels');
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
  pole?: boolean;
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
export const LabelDesign = ({ label, publicUrl, length, onLength, children, pole }: DesignProps) => (
  <>
    <LengthChoice length={length} onLength={onLength} />
    {children}
    {label && publicUrl && <LabelPicture label={label} publicUrl={publicUrl} length={length} pole={pole} />}
  </>
);

interface PictureProps {
  label: LabelContent;
  publicUrl: string;
  length: LabelLength;
  /** Many at once are kept smaller, because each dot takes memory. */
  scale?: number;
  pole?: boolean;
}

async function prepareLabel(length: number, poleCode?: string) {
  await loadFonts(length);
  if (poleCode) return (await import('./bars.js')).barsOf(poleCode);
  return undefined;
}

/** The label as the printer gets it. */
export function LabelPicture({ label, publicUrl, length, scale = 1, pole = false }: PictureProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string>();
  const { code, name, assetTag, consumable, slotMap } = label;
  useEffect(() => {
    let isCurrent = true;
    setError(undefined);
    void prepareLabel(length, pole ? code : undefined).then((bars) => {
      if (!isCurrent) return;
      const shown = canvas.current!;
      if (scale === 1) return drawLabel(shown, label, publicUrl, length, bars);
      const whole = document.createElement('canvas');
      drawLabel(whole, label, publicUrl, length, bars);
      shown.getContext('2d')!.drawImage(whole, 0, 0, shown.width, shown.height);
    }).catch(() => {
      if (isCurrent) setError('Could not draw the label. Reload and try again.');
    });
    return () => {
      isCurrent = false;
    };
  }, [code, name, assetTag, consumable?.code, consumable?.name, slotMap?.position, slotMap?.split, publicUrl, length, pole]);
  return (
    <>
      <canvas
        key={pole ? 'pole' : 'qr'}
        ref={canvas}
        class="label-preview"
        width={length * DOTS_PER_MM * scale}
        height={PICTURE_WIDTH * scale}
        role="img"
        aria-label={`${pole ? 'Pole label' : 'Label'} for ${code}${consumable ? ` and ${consumable.code}` : ''}`}
      />
      <Problem text={error} />
    </>
  );
}

interface SendOptions {
  publicUrl: string;
  length: LabelLength;
  /** Sending the same request again after a lost answer does not make a second job. */
  request: string;
  design?: Design;
}

/** Draws the label and hands it to the computer with the printer. Returns the number of the job. */
export async function sendLabel(thing: Thing, { publicUrl, length, request, design }: SendOptions): Promise<number> {
  const canvas = document.createElement('canvas');
  const pole = design === 'pole';
  const pair = pole ? undefined : design;
  const bars = await prepareLabel(length, pole ? thing.code : undefined);
  drawLabel(canvas, labelOf(thing, design), publicUrl, length, bars);
  const { id } = await api.sendLabel({
    request, thing: pair?.bin.id ?? thing.id, consumable: pair?.consumable.id, pole, length, picture: readPicture(canvas),
  });
  saveSent([...readSent(), id]);
  return id;
}
