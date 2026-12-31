import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { isEastern } from '../../shared/letters.js';
import { BIG_LENGTH, printerCode, sizeName, SMALL_LENGTH, type PrinterTarget } from '../../shared/printers.js';
import { LABEL_LENGTHS, savedLabelLength, type ItemLabel, type LabelLength } from '../../shared/printing.js';
import type { Thing } from '../../shared/types.js';
import { zebraWidth } from '../../shared/zpl.js';
import { api, Refused } from '../api.js';
import { forAccount } from '../account-storage.js';
import { useSaved } from '../hooks.js';
import { Choice, Problem } from '../ui.js';
import { drawLabel, drawZebra, labelOf, loadFonts, readPicture, readZebra, tapeSize, textOf, type LabelContent, type LabelDesign as Design, type LabelSource } from './picture.js';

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
  itemLabel?: ItemLabel | undefined;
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
      <span class="label-size">{sizeName(option)} <small class="text-inherit opacity-75">{option} mm</small></span>,
    ])}
    onChange={(next) => onLength(LABEL_LENGTHS.find((option) => String(option) === next)!)}
  />
);

export const ItemLabelChoice = ({ value, onChange, label = 'Item label' }: { value: ItemLabel; onChange: (next: ItemLabel) => void; label?: string }) => (
  <Choice label={label} value={value} options={[['serial', 'Serial number'], ['id', 'ID']]} onChange={onChange} />
);

/** The size of the label, and how it will look. */
export const LabelDesign = ({ printer, thing, design, publicUrl, length, onLength, bigOnly, children, itemLabel }: DesignProps) => (
  <>
    {printer.media === 'tape' && <SizeChoice length={length} onLength={onLength} bigOnly={bigOnly} />}
    {children}
    {publicUrl && <LabelPicture printer={printer} {...previewOf(thing, design, itemLabel)} publicUrl={publicUrl} length={length} />}
  </>
);

export const previewOf = (thing: LabelSource, design: Design, itemLabel?: ItemLabel) => ({
  label: labelOf(thing, design, itemLabel), pole: design === 'pole',
});

interface PictureProps {
  printer: PrinterTarget;
  label: LabelContent;
  publicUrl: string;
  length: LabelLength;
  /** Many at once are kept smaller, because each dot takes memory. */
  scale?: number;
  pole?: boolean;
  class?: string;
}

const isSmall = ({ printer, length }: Pick<PictureProps, 'printer' | 'length'>) => printer.kind !== 'zebra' && length === SMALL_LENGTH;

/** Only the server has the font for Japanese and Chinese, which has several megabytes. */
async function drawnByServer({ printer, label, length, pole }: PictureProps) {
  const { png } = await api.labelPicture(label, printer.kind === 'zebra' ? { dpi: printer.dpi } : { length, pole });
  if (png === null) return;
  const image = new Image();
  image.src = `data:image/png;base64,${png}`;
  await image.decode();
  return (canvas: HTMLCanvasElement) => {
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d')!.drawImage(image, 0, 0);
  };
}

async function prepareLabel(options: PictureProps): Promise<{ draw: (canvas: HTMLCanvasElement) => void; isServed: boolean }> {
  const { printer, label, length, publicUrl, pole } = options;
  const zebra = printer.kind === 'zebra';
  if (zebra && (pole || label.consumable)) throw new Error('This label needs a tape printer.');
  const served = isSmall(options) || (!zebra && (label.shelfMap || label.drawerMap)) || isEastern(textOf(label)) ? await drawnByServer(options) : undefined;
  if (served) return { draw: served, isServed: true };
  await loadFonts();
  const bars = label.consumable ? undefined : await (await import('./bars.js')).barsOf(label.code);
  return {
    draw: (canvas) => zebra ? drawZebra(canvas, label, publicUrl, printer.dpi, bars) : drawLabel(canvas, label, publicUrl, length, bars, pole),
    isServed: false,
  };
}

const pictureIn = (canvas: HTMLCanvasElement, { printer, length }: PictureProps) => printer.kind === 'zebra'
  ? { length: 25 as const, picture: readZebra(canvas) }
  : { length, picture: readPicture(canvas) };

function pictureKey({ printer, label, publicUrl, length, pole = false }: PictureProps) {
  const { code, name, assetTag, consumable, slotMap, printerCode } = label;
  return JSON.stringify([printer.kind, printer.dpi, length, pole, publicUrl, code, name, assetTag, consumable?.code, consumable?.name, slotMap, label.shelfMap, label.drawerMap, printerCode, label.labelSerial]);
}

const previews = new Map<string, { ready: Promise<ReturnType<typeof pictureIn> | undefined>; show: (whole: HTMLCanvasElement) => void }>();

/** The label as the printer gets it. */
export function LabelPicture({ printer, label, publicUrl, length, scale = 1, pole = false, class: more = '' }: PictureProps) {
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
    const ready = prepareLabel(options).then(({ draw, isServed }) => {
      const whole = document.createElement('canvas');
      draw(whole);
      show(whole);
      return isServed ? pictureIn(whole, options) : undefined;
    }).catch((failure) => {
      if (isCurrent) setError(failure instanceof Refused ? `${failure.message}.` : 'Could not draw the label. Reload and try again.');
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
      class={`label-preview ${more}`}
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
  itemLabel?: ItemLabel | undefined;
  printer: PrinterTarget;
  publicUrl: string;
  length: LabelLength;
  /** Sending the same request again after a lost answer does not make a second job. */
  request: string;
  design?: Design;
  signal?: AbortSignal;
}

export async function pictureFor(options: PictureProps) {
  const preview = previews.get(pictureKey(options));
  const picture = await preview?.ready;
  if (picture) return picture;
  const canvas = document.createElement('canvas');
  (await prepareLabel(options)).draw(canvas);
  preview?.show(canvas);
  return pictureIn(canvas, options);
}

async function send(thing: string, label: LabelContent, { printer, publicUrl, length, request, design, signal }: SendOptions) {
  const pole = design === 'pole';
  const pair = pole ? undefined : design;
  const picture = await pictureFor({ printer, label, publicUrl, length: savedLabelLength(length), pole });
  signal?.throwIfAborted();
  const { id } = await api.sendLabel({
    request, thing: pair?.bin.id ?? thing, consumable: pair?.consumable.id, pole, printerId: printer.id,
    stickerCode: label.printerCode,
    labelSerial: label.labelSerial,
    ...picture,
  });
  saveSent([...readSent(), id]);
  return id;
}

export const sendLabel = (thing: Thing, options: SendOptions) => send(thing.id, labelOf(thing, options.design, options.itemLabel), options);

export const stickerOf = (source: PrinterTarget): LabelContent => ({
  code: printerCode(source), name: source.name, assetTag: '', printerCode: printerCode(source),
});

export const sendSticker = (source: PrinterTarget, printer: PrinterTarget, publicUrl: string, request: string) =>
  send(`prn-${source.id}`, stickerOf(source), { printer, publicUrl, request, length: SMALL_LENGTH });
