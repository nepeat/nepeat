import { useEffect, useRef } from 'preact/hooks';
import { LABEL_LENGTHS, type LabelLength } from '../../shared/printing.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { useSaved } from '../hooks.js';
import { Choice } from '../ui.js';
import { drawLabel, labelOf, loadFonts, readPicture, type LabelContent } from './picture.js';

const LENGTH_HINTS = { 100: '', 75: ', for small bins', 42: ', code only' } as const;
const SENT = 'sent-labels';

/** The jobs sent from this device that may still need someone. */
export const readSent = (): number[] => {
  try {
    return JSON.parse(localStorage.getItem(SENT) ?? '[]') as number[];
  } catch {
    return [];
  }
};
export const saveSent = (jobs: number[]) => localStorage.setItem(SENT, JSON.stringify(jobs));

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
}

/** The length of the label, and how it will look. */
export const LabelDesign = ({ label, publicUrl, length, onLength }: DesignProps) => (
  <>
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
    {label && publicUrl && <Preview label={label} publicUrl={publicUrl} length={length} />}
  </>
);

function Preview({ label, publicUrl, length }: { label: LabelContent; publicUrl: string; length: LabelLength }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { code, type, name, assetTag } = label;
  useEffect(() => {
    let isCurrent = true;
    void loadFonts(length).then(() => {
      if (isCurrent) drawLabel(canvas.current!, label, publicUrl, length);
    });
    return () => {
      isCurrent = false;
    };
  }, [code, type, name, assetTag, publicUrl, length]);
  return <canvas ref={canvas} class="label-preview" role="img" aria-label={`Label for ${code}`} />;
}

interface SendOptions {
  publicUrl: string;
  length: LabelLength;
  /** Sending the same request again after a lost answer does not make a second job. */
  request: string;
}

/** Draws the label and hands it to the computer with the printer. Returns the number of the job. */
export async function sendLabel(thing: Thing, { publicUrl, length, request }: SendOptions): Promise<number> {
  const canvas = document.createElement('canvas');
  await loadFonts(length);
  drawLabel(canvas, labelOf(thing), publicUrl, length);
  const { id } = await api.sendLabel({ request, thing: thing.id, length, picture: readPicture(canvas) });
  saveSent([...readSent(), id]);
  return id;
}
