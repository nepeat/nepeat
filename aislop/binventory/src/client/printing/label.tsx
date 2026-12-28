import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { FOLD_LENGTH, printerCode, type PrinterTarget } from '../../shared/printers.js';
import { LABEL_LENGTHS, type LabelLength } from '../../shared/printing.js';
import type { Thing } from '../../shared/types.js';
import { zebraWidth } from '../../shared/zpl.js';
import { api } from '../api.js';
import { forAccount } from '../account-storage.js';
import { useSaved } from '../hooks.js';
import { Choice, Problem } from '../ui.js';
import { drawLabel, drawZebra, FOLD_AT, labelOf, loadFonts, readPicture, readZebra, tapeSize, type LabelContent, type LabelDesign as Design, type LabelSource } from './picture.js';

const LENGTH_HINTS = { 100: '', 75: '', 42: ', code only', [FOLD_LENGTH]: ' over the edge' };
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
  printer: PrinterTarget;
  thing: LabelSource;
  design: Design;
  publicUrl: string | undefined;
  length: LabelLength;
  onLength: (length: LabelLength) => void;
  children?: ComponentChildren;
}

export const LengthChoice = ({ length, onLength, flat }: Pick<DesignProps, 'length' | 'onLength'> & { flat?: boolean }) => (
  <Choice
    label="Length"
    value={String(length)}
    options={LABEL_LENGTHS.map((option) => [
      String(option),
      <span class={option === FOLD_LENGTH ? 'fold-choice' : undefined}>
        {option} mm{option === FOLD_LENGTH && !flat && <span class="fold-hint">, folds</span>}
        <span class="hint">{option === FOLD_LENGTH && flat ? '' : LENGTH_HINTS[option]}</span>
      </span>,
    ])}
    onChange={(next) => onLength(LABEL_LENGTHS.find((option) => String(option) === next)!)}
  />
);

/** The length of the label, and how it will look. */
export const LabelDesign = ({ printer, thing, design, publicUrl, length, onLength, children }: DesignProps) => (
  <>
    {printer.media === 'tape' && <LengthChoice length={length} onLength={onLength} flat={!!(thing.drawer || thing.drawerSize)} />}
    {children}
    {publicUrl && <LabelPicture printer={printer} {...previewOf(thing, design)} publicUrl={publicUrl} length={length} />}
  </>
);

export const previewOf = (thing: LabelSource, design: Design) => ({
  label: labelOf(thing, design), pole: design === 'pole', flat: !!(thing.drawer || thing.drawerSize),
});

interface PictureProps {
  flat?: boolean;
  printer: PrinterTarget;
  label: LabelContent;
  publicUrl: string;
  length: LabelLength;
  /** Many at once are kept smaller, because each dot takes memory. */
  scale?: number;
  pole?: boolean;
}

async function prepareLabel({ printer, label, length, publicUrl, pole }: PictureProps) {
  if (printer.kind === 'zebra') {
    if (pole || label.consumable) throw new Error('This label needs a tape printer.');
    await loadFonts(25);
    return (canvas: HTMLCanvasElement) => drawZebra(canvas, label, publicUrl, printer.dpi);
  }
  if (length === FOLD_LENGTH) {
    const { png } = await api.foldLabel(label);
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    return (canvas: HTMLCanvasElement) => {
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext('2d')!.drawImage(image, 0, 0);
    };
  }
  await loadFonts(length);
  const bars = pole ? await (await import('./bars.js')).barsOf(label.code) : undefined;
  return (canvas: HTMLCanvasElement) => drawLabel(canvas, label, publicUrl, length, bars);
}

/** The label as the printer gets it. */
export function LabelPicture({ printer, label, publicUrl, length, scale = 1, pole = false, flat }: PictureProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string>();
  const { code, name, assetTag, consumable, slotMap, printerCode } = label;
  const zebra = printer.kind === 'zebra';
  const { width, height } = zebra ? { width: zebraWidth(printer.dpi), height: printer.dpi } : tapeSize(length);
  useEffect(() => {
    let isCurrent = true;
    setError(undefined);
    void prepareLabel({ printer, label, publicUrl, length, pole }).then((draw) => {
      if (!isCurrent) return;
      const shown = canvas.current!;
      if (scale === 1) return draw(shown);
      const whole = document.createElement('canvas');
      draw(whole);
      shown.getContext('2d')!.drawImage(whole, 0, 0, shown.width, shown.height);
    }).catch(() => {
      if (isCurrent) setError('Could not draw the label. Reload and try again.');
    });
    return () => {
      isCurrent = false;
    };
  }, [code, name, assetTag, consumable?.code, consumable?.name, slotMap?.position, slotMap?.split, printerCode, publicUrl, length, pole, zebra, printer.dpi, scale]);
  const picture = (
    <canvas
      key={pole ? 'pole' : 'qr'}
      ref={canvas}
      class="label-preview"
      width={width * scale}
      height={Math.round(height * scale)}
      role="img"
      aria-label={`${pole ? 'Pole label' : 'Label'} for ${code}${consumable ? ` and ${consumable.code}` : ''}`}
    />
  );
  return (
    <>
      {!zebra && length === FOLD_LENGTH && !flat ? (
        <div class="fold-preview">
          {picture}
          <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Fold at 8 mm">
            <path d={`M42 ${FOLD_AT}h118m80 0h118`} stroke="currentColor" stroke-width="2" stroke-dasharray="7 5" />
            <text x={width / 2} y={FOLD_AT + 8} text-anchor="middle" fill="currentColor" font-size="20" font-weight="700">Fold</text>
          </svg>
        </div>
      ) : picture}
      <Problem text={error} />
    </>
  );
}

interface SendOptions {
  printer: PrinterTarget;
  publicUrl: string;
  length: LabelLength;
  /** Sending the same request again after a lost answer does not make a second job. */
  request: string;
  design?: Design;
}

export async function pictureFor(options: PictureProps) {
  const canvas = document.createElement('canvas');
  const draw = await prepareLabel(options);
  draw(canvas);
  if (options.printer.kind === 'zebra') return { length: 25 as const, picture: readZebra(canvas) };
  return { length: options.length, picture: readPicture(canvas) };
}

async function send(thing: string, label: LabelContent, { printer, publicUrl, length, request, design }: SendOptions) {
  const pole = design === 'pole';
  const pair = pole ? undefined : design;
  const { id } = await api.sendLabel({
    request, thing: pair?.bin.id ?? thing, consumable: pair?.consumable.id, pole, printerId: printer.id,
    ...await pictureFor({ printer, label, publicUrl, length, pole }),
  });
  saveSent([...readSent(), id]);
  return id;
}

export const sendLabel = (thing: Thing, options: SendOptions) => send(thing.id, labelOf(thing, options.design), options);

export const stickerOf = (source: PrinterTarget): LabelContent => ({
  code: printerCode(source), name: source.name, assetTag: '', printerCode: printerCode(source),
});

export const sendSticker = (source: PrinterTarget, printer: PrinterTarget, publicUrl: string, request: string) =>
  send(`prn-${source.id}`, stickerOf(source), { printer, publicUrl, request, length: 75 });
