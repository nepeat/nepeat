import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { BIG_LENGTH, printerCode, sizeName, SMALL_LENGTH, type PrinterTarget } from '../../shared/printers.js';
import { LABEL_LENGTHS, savedLabelLength, type LabelLength } from '../../shared/printing.js';
import type { Thing } from '../../shared/types.js';
import { zebraWidth } from '../../shared/zpl.js';
import { api } from '../api.js';
import { forAccount } from '../account-storage.js';
import { useSaved } from '../hooks.js';
import { Choice, Problem } from '../ui.js';
import { drawLabel, drawZebra, labelOf, loadFonts, readPicture, readZebra, tapeSize, type LabelContent, type LabelDesign as Design, type LabelSource } from './picture.js';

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
  const [settings, save] = useSaved('label-printer', { length: BIG_LENGTH as number });
  const length = savedLabelLength(settings.length);
  return [length, (next: LabelLength) => save({ length: next })] as const;
}

interface DesignProps {
  printer: PrinterTarget;
  thing: LabelSource;
  design: Design;
  publicUrl: string | undefined;
  length: LabelLength;
  onLength: (length: LabelLength) => void;
  /** Pole and shared labels have no other size. */
  bigOnly?: boolean;
  children?: ComponentChildren;
}

export const SizeChoice = ({ length, onLength, bigOnly }: Pick<DesignProps, 'length' | 'onLength' | 'bigOnly'>) => (
  <Choice
    label="Size"
    value={String(length)}
    options={LABEL_LENGTHS.filter((option) => !bigOnly || option === BIG_LENGTH).map((option) => [
      String(option),
      <span class="label-size">{sizeName(option)} <small>{option} mm</small></span>,
    ])}
    onChange={(next) => onLength(LABEL_LENGTHS.find((option) => String(option) === next)!)}
  />
);

/** The size of the label, and how it will look. */
export const LabelDesign = ({ printer, thing, design, publicUrl, length, onLength, bigOnly, children }: DesignProps) => (
  <>
    {printer.media === 'tape' && <SizeChoice length={length} onLength={onLength} bigOnly={bigOnly} />}
    {children}
    {publicUrl && <LabelPicture printer={printer} {...previewOf(thing, design)} publicUrl={publicUrl} length={length} />}
  </>
);

export const previewOf = (thing: LabelSource, design: Design) => ({
  label: labelOf(thing, design), pole: design === 'pole',
});

interface PictureProps {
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
    await loadFonts();
    const bars = await (await import('./bars.js')).barsOf(label.code);
    return (canvas: HTMLCanvasElement) => drawZebra(canvas, label, publicUrl, printer.dpi, bars);
  }
  if (length === SMALL_LENGTH) {
    const { png } = await api.smallLabel(label);
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    return (canvas: HTMLCanvasElement) => {
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext('2d')!.drawImage(image, 0, 0);
    };
  }
  await loadFonts();
  const bars = label.consumable ? undefined : await (await import('./bars.js')).barsOf(label.code);
  return (canvas: HTMLCanvasElement) => drawLabel(canvas, label, publicUrl, length, bars, pole);
}

function pictureKey({ printer, label, publicUrl, length, pole = false }: PictureProps) {
  const { code, name, assetTag, consumable, slotMap, printerCode } = label;
  return JSON.stringify([printer.kind, printer.dpi, length, pole, publicUrl, code, name, assetTag, consumable?.code, consumable?.name, slotMap, printerCode]);
}

const previews = new Map<string, { ready: Promise<string | undefined>; show: (whole: HTMLCanvasElement) => void }>();

/** The label as the printer gets it. */
export function LabelPicture({ printer, label, publicUrl, length, scale = 1, pole = false }: PictureProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string>();
  const { code, consumable } = label;
  const options = { printer, label, publicUrl, length, pole };
  const key = pictureKey(options);
  const zebra = printer.kind === 'zebra';
  const { width, height } = zebra ? { width: zebraWidth(printer.dpi), height: printer.dpi } : tapeSize(length);
  useLayoutEffect(() => {
    let isCurrent = true;
    setError(undefined);
    const show = (whole: HTMLCanvasElement) => {
      if (!isCurrent) return;
      const shown = canvas.current!;
      shown.getContext('2d')!.drawImage(whole, 0, 0, shown.width, shown.height);
      setError(undefined);
    };
    const ready = prepareLabel(options).then((draw) => {
      const whole = document.createElement('canvas');
      draw(whole);
      show(whole);
      return !zebra && length === SMALL_LENGTH ? readPicture(whole) : undefined;
    }).catch(() => {
      if (isCurrent) setError('Could not draw the label. Reload and try again.');
      return undefined;
    });
    const preview = { ready, show };
    previews.set(key, preview);
    return () => {
      isCurrent = false;
      if (previews.get(key) === preview) previews.delete(key);
    };
  }, [key, scale]);
  const picture = (
    <canvas
      key={key}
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
      {picture}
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
  const preview = previews.get(pictureKey(options));
  const picture = await preview?.ready;
  if (picture) return { length: SMALL_LENGTH, picture } as const;
  const canvas = document.createElement('canvas');
  const draw = await prepareLabel(options);
  draw(canvas);
  preview?.show(canvas);
  if (options.printer.kind === 'zebra') return { length: 25 as const, picture: readZebra(canvas) };
  return { length: options.length, picture: readPicture(canvas) };
}

async function send(thing: string, label: LabelContent, { printer, publicUrl, length, request, design }: SendOptions) {
  const pole = design === 'pole';
  const pair = pole ? undefined : design;
  const { id } = await api.sendLabel({
    request, thing: pair?.bin.id ?? thing, consumable: pair?.consumable.id, pole, printerId: printer.id,
    stickerCode: label.printerCode,
    ...await pictureFor({ printer, label, publicUrl, length: savedLabelLength(length), pole }),
  });
  saveSent([...readSent(), id]);
  return id;
}

export const sendLabel = (thing: Thing, options: SendOptions) => send(thing.id, labelOf(thing, options.design), options);

export const stickerOf = (source: PrinterTarget): LabelContent => ({
  code: printerCode(source), name: source.name, assetTag: '', printerCode: printerCode(source),
});

export const sendSticker = (source: PrinterTarget, printer: PrinterTarget, publicUrl: string, request: string) =>
  send(`prn-${source.id}`, stickerOf(source), { printer, publicUrl, request, length: SMALL_LENGTH });
