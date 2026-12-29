import { useEffect, useRef } from 'preact/hooks';
import { pairingLabel } from '../../daemon/pairing-label.js';
import { BIG_LENGTH, DOTS_PER_MM, LABEL_LENGTHS, PICTURE_WIDTH, pictureBytes, sizeName, SMALL_LENGTH, type PrinterTarget } from '../../shared/printers.js';
import type { ItemLabel, LabelLength, LabelPair } from '../../shared/printing.js';
import { slotsOf, type Split } from '../../shared/slots.js';
import { nestsIn } from '../../shared/tree.js';
import type { Thing } from '../../shared/types.js';
import { zebraWidth } from '../../shared/zpl.js';
import { LabelChoice, type Ticks } from '../printing/choice.js';
import { ItemLabelChoice, LabelDesign, LabelPicture, previewOf, stickerOf } from '../printing/label.js';
import { MoreLabels } from '../printing/more-labels.js';
import { tapeSize, type LabelDesign as Design } from '../printing/picture.js';
import { Queue, useRemoval } from '../printing/queue.js';
import { Block, Kept } from './block.js';
import { bin, cables, drill, garage, longName, organizer, overview, PRINTERS, put, rackOf, FRAMES, referTo, screws, server, splitBin, thing } from './data.js';
import { DEFAULT_ROWS } from '../drawers.js';
import { useState } from 'preact/hooks';

const MM_PER_INCH = 25.4;
const publicUrl = location.origin;

interface Size {
  name: string;
  printer: PrinterTarget;
  length: LabelLength;
  /** How wide the printed label is, in mm. */
  wide: number;
}

const TAPE: Size[] = LABEL_LENGTHS.map((length) => ({
  name: `${sizeName(length)}, ${length} mm`, printer: PRINTERS.tape, length, wide: tapeSize(length).width / DOTS_PER_MM,
}));
const ZEBRA: Size[] = ([203, 300] as const).map((dpi) => ({
  name: `Zebra, ${dpi} dpi`, printer: PRINTERS[dpi], length: 100, wide: (zebraWidth(dpi) / dpi) * MM_PER_INCH,
}));
const ALL = [...TAPE, ...ZEBRA];
const BIG = TAPE.filter(({ length }) => length === BIG_LENGTH);

const slotOf = (name: string, split: Split, at: number) => {
  const { contents } = splitBin(name, split);
  return Object.assign(contents[at]!, { name: slotsOf(split)[at]!.position });
};
const sevenths = slotOf('Paper sorter', { axis: 'deep', steps: 7, cuts: [1, 2, 3, 4, 5, 6] }, 2);
const across = slotOf('Hardware tote', { axis: 'across', cuts: [3] }, 0);
const deep = slotOf('Hardware tote', { axis: 'deep', cuts: [2, 4] }, 1);
const drawer = organizer('Small parts', DEFAULT_ROWS, 12).contents[9]!;
const pairOf = (holder: Thing, consumable: Thing): LabelPair => ({ bin: referTo(holder), consumable: referTo(consumable) });

const KINDS: { name: string; thing: Thing; design?: Design; sizes?: Size[] }[] = [
  { name: 'Bin', thing: cables },
  { name: 'Item', thing: drill, sizes: ALL },
  { name: 'Location', thing: garage },
  { name: 'Level', thing: rackOf(FRAMES[0]!, 3).levels[1]!.level },
  { name: 'Split bin, left to right', thing: across },
  { name: 'Split bin, front to back', thing: deep },
  { name: 'Split bin, sevenths', thing: sevenths },
  { name: 'Organizer drawer', thing: drawer },
  { name: 'Without a name', thing: bin('Bin') },
  { name: 'Long name', thing: bin(longName) },
  { name: 'Long name, one word', thing: bin('Weihnachtsbaumbeleuchtungsverlängerungskabel') },
  { name: 'Japanese', thing: bin('電源ケーブル USB') },
  { name: 'Chinese, long name', thing: bin('备用螺丝、垫圈和各种电子元件，以及家里不再使用的所有东西的零件') },
  { name: 'Long name, level', thing: rackOf(FRAMES[0]!, 3, undefined, longName).levels[0]!.level },
  { name: 'Asset tag', thing: server },
  { name: 'Asset tag, long name', thing: thing(longName, { assetTag: 'HOME-0003' }) },
  { name: 'Pole', thing: cables, design: 'pole', sizes: BIG },
  { name: 'Pole, long name', thing: bin(longName), design: 'pole', sizes: BIG },
  { name: 'Shared', thing: cables, design: pairOf(cables, screws), sizes: BIG },
  { name: 'Shared, split bin', thing: across, design: pairOf(across, screws), sizes: BIG },
  { name: 'Shared, Japanese', thing: cables, design: pairOf(bin('電子部品の棚'), thing('六角ナットとワッシャー')), sizes: BIG },
  { name: 'Shared, long names', thing: cables, design: pairOf(bin(longName), thing(longName)), sizes: BIG },
];

const Printed = ({ size: { name, printer, length, wide }, ...label }: { size: Size } & ReturnType<typeof previewOf>) => (
  <figure class="ux-label" style={{ '--wide': wide }}>
    <LabelPicture printer={printer} length={length} publicUrl={publicUrl} {...label} />
    <figcaption>{name}</figcaption>
  </figure>
);

const PAIRING = { url: 'https://binventory.example.com/printer#pair=ABCDEF234567', code: 'ABCDEF234567', fingerprint: 'Xj7P-f_b7x2AR', expiresAt: Date.UTC(2026, 11, 27, 17, 48) };
const OFFLINE = { error: 'Could not reach the inventory server', address: '192.0.2.17' };

/** The dots that the commands for a printer carry, one bit each, with a 1 for white. */
function dotsIn(commands: Uint8Array, isTape: boolean): Uint8Array {
  const text = new TextDecoder('latin1').decode(commands);
  if (isTape) {
    const { index, 0: { length }, 1: rows } = /BITMAP (?:\d+,){3}(\d+),0,/.exec(text)!;
    const dots = new Uint8Array(pictureBytes(SMALL_LENGTH)).fill(255);
    dots.set(commands.subarray(index + length, index + length + Number(rows) * PICTURE_WIDTH / 8));
    return dots;
  }
  const hex = /\^GFA,(?:\d+,){3}([0-9A-F]+)/.exec(text)![1]!;
  return Uint8Array.from(hex.match(/../g)!, (byte) => parseInt(byte, 16) ^ 0xff);
}

/** What a print station prints by itself while it waits to be paired. */
function StationLabel({ size: { name, printer, wide }, notice }: { size: Size; notice: Parameters<typeof pairingLabel>[0] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const isTape = printer.media === 'tape';
  const { width, height } = isTape ? tapeSize(SMALL_LENGTH) : { width: zebraWidth(printer.dpi), height: printer.dpi };
  useEffect(() => {
    const dots = dotsIn(pairingLabel(notice, printer.kind, printer.dpi), isTape);
    const pen = canvas.current?.getContext('2d');
    if (!pen) return;
    const picture = pen.createImageData(width, height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dot = y * width + x;
        picture.data.fill(dots[dot >> 3]! & (0x80 >> (dot & 7)) ? 255 : 0, (y * width + x) * 4, (y * width + x) * 4 + 3);
        picture.data[(y * width + x) * 4 + 3] = 255;
      }
    }
    pen.putImageData(picture, 0, 0);
  }, []);
  return (
    <figure class="ux-label" style={{ '--wide': wide }}>
      <canvas ref={canvas} class="label-preview" width={width} height={height} role="img" aria-label="Label of a print station" />
      <figcaption>{name}</figcaption>
    </figure>
  );
}
const STATION = [TAPE.find(({ length }) => length === SMALL_LENGTH)!, ...ZEBRA];

const places = [cables, across, put(garage, bin('Winter gear', { binColor: 'red' }))[0]!];
function QueueWithUndo() {
  const [wanted, setWanted] = useState<readonly Thing[]>(places);
  const removal = useRemoval(wanted, (things, isWanted) => setWanted(places.filter((each) => things.includes(each) ? isWanted : wanted.includes(each))));
  return (
    <>
      <Queue printer={PRINTERS.tape} things={wanted} publicUrl={publicUrl} length={100} designFor={() => undefined} disabled={false} removal={removal} />
      {removal.message}
    </>
  );
}

const rack = rackOf(FRAMES[0]!, 3);
const nests = nestsIn([rack.shelf, ...rack.levels.map(({ level }) => level), ...rack.levels.flatMap(({ things }) => things as Thing[])], garage.id);

export const Labels = () => (
  <>
    <Block name="Custom label" wide>
      <MoreLabels mode="custom" printer={PRINTERS.tape} overview={overview} action={{ busy: false, error: undefined, run: async () => {} }}>
        {null}
      </MoreLabels>
    </Block>
    {KINDS.map(({ name, thing, design, sizes = ALL }) => (
      <Block key={name} name={name} wide>
        <div class="ux-labels">{sizes.map((size) => <Printed key={size.name} size={size} {...previewOf(thing, design)} />)}</div>
      </Block>
    ))}
    <Block name="Printer sticker" wide>
      <div class="ux-labels">{STATION.map((size) => <Printed key={size.name} size={size} label={stickerOf(PRINTERS[203])} pole={false} />)}</div>
    </Block>
    <Block name="Station pairing" wide>
      <div class="ux-labels">{STATION.map((size) => <StationLabel key={size.name} size={size} notice={PAIRING} />)}</div>
    </Block>
    <Block name="Station without a connection" wide>
      <div class="ux-labels">{STATION.map((size) => <StationLabel key={size.name} size={size} notice={OFFLINE} />)}</div>
    </Block>
    <Block name="Item label">
      <Kept initial={'serial' as ItemLabel}>{(value, onChange) => <ItemLabelChoice value={value} onChange={onChange} />}</Kept>
    </Block>
    <Block name="Size and preview">
      <Kept initial={100 as LabelLength}>
        {(length, setLength) => <LabelDesign printer={PRINTERS.tape} thing={cables} design={undefined} publicUrl={publicUrl} length={length} onLength={setLength} />}
      </Kept>
    </Block>
    <Block name="Which labels to print">
      <Kept initial={{} as Ticks}>{(ticks, onChange) => <LabelChoice nests={nests} ticks={ticks} onChange={onChange} canHide />}</Kept>
    </Block>
    <Block name="Queue" wide><QueueWithUndo /></Block>
  </>
);
