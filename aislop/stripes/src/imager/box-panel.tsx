import type { SVGAttributes } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Actions, Field, Panel } from '@aislop/frontend/parts';
import { Barcode } from '../client/barcode.js';
import { cradle, fail, lab, useLab } from '../client/lab.js';
import { TraceButton } from '../client/trace.js';
import { settingById } from '../data/catalogue.js';
import { captureBox, path, PRINT_MODULES, SHAPES, TYPES, type Box, type PatternType, type Shape } from './box.js';
import { startCapture, stopCapture, type CaptureOptions } from './capture.js';

type Stroke = [number, number][];

const FORMATS = [[1, 'JPEG'], [3, 'BMP'], [4, 'TIFF']] as const;
const BITS = [[2, '8 bit'], [1, '4 bit'], [0, '1 bit']] as const;

/** Black on white also in the dark look, so that a scanner reads it. */
function BoxArt({ box, strokes, ...rest }: { box: Box; strokes: Stroke[] } & SVGAttributes<SVGSVGElement>) {
  return <svg viewBox={`0 0 ${box.width} ${box.height}`} role="img" aria-label="Capture box" {...rest}>
    <rect width={box.width} height={box.height} fill="#fff" />
    <path d={path(box.black)} fill="#000" shape-rendering="crispEdges" />
    {strokes.map((stroke, index) => <polyline key={index} fill="none" stroke="#000" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"
      points={(stroke.length > 1 ? stroke : [...stroke, ...stroke]).join(' ')} />)}
  </svg>;
}

/** Every module takes the same whole number of device pixels. */
function useCrispWidth(box: Box) {
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number>();
  useLayoutEffect(() => {
    const fit = () => {
      const space = host.current!.clientWidth;
      const modules = Math.floor(Math.min(space / box.width, innerHeight * 0.6 / box.height) * devicePixelRatio);
      setWidth(modules > 0 ? box.width * modules / devicePixelRatio : space);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, [box.width, box.height]);
  return { host, width };
}

function Pad({ box, strokes, draw }: { box: Box; strokes: Stroke[]; draw: (change: (strokes: Stroke[]) => Stroke[]) => void }) {
  const { host, width } = useCrispWidth(box);
  const pointer = useRef<number | undefined>(undefined);
  const { inner } = box;

  function point(event: PointerEvent): [number, number] {
    const area = (event.currentTarget as SVGSVGElement).getBoundingClientRect();
    const clamp = (value: number, from: number, size: number) => Math.round(Math.min(from + size, Math.max(from, value)) * 10) / 10;
    return [
      clamp((event.clientX - area.left) / area.width * box.width, inner.x, inner.width),
      clamp((event.clientY - area.top) / area.height * box.height, inner.y, inner.height),
    ];
  }

  return <div class="min-w-0 rounded-md bg-white [&>svg]:mx-auto [&>svg]:block [&>svg]:h-auto [&>svg]:max-w-full [&>svg]:cursor-crosshair [&>svg]:touch-none [&>svg]:select-none" ref={host}>
    <BoxArt box={box} strokes={strokes} width={width}
      onPointerDown={event => {
        if (pointer.current !== undefined || event.button !== 0) return;
        pointer.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
        const start = point(event);
        draw(all => [...all, [start]]);
      }}
      onPointerMove={event => {
        if (event.pointerId !== pointer.current) return;
        const next = point(event);
        draw(all => [...all.slice(0, -1), [...all.at(-1) ?? [], next]]);
      }}
      onLostPointerCapture={() => { pointer.current = undefined; }} />
  </div>;
}

/** Only on paper: the same box in several sizes, in real millimetres. */
function Sheet({ type, shape, box, strokes }: { type: PatternType; shape: Shape; box: Box; strokes: Stroke[] }) {
  return <div class="imager-sheet">
    {PRINT_MODULES.map(module => <figure key={module}>
      <figcaption>Type {type} · {shape} · {Math.round(SHAPES[shape].width * module)} × {Math.round(SHAPES[shape].height * module)} mm</figcaption>
      <BoxArt box={box} strokes={strokes} width={`${box.width * module}mm`} height={`${box.height * module}mm`} />
    </figure>)}
  </div>;
}

export function BoxPanel() {
  const { scanner } = useLab();
  const [type, setType] = useState<PatternType>(8);
  const [shape, setShape] = useState<Shape>('4:1');
  const [format, setFormat] = useState<CaptureOptions['format']>(1);
  const [bits, setBits] = useState(2);
  const [quality, setQuality] = useState(65);
  const [on, setOn] = useState(false);
  /** Settings that the scanner did not take. */
  const [kept, setKept] = useState<number[]>([]);
  const [code, setCode] = useState<number>();
  const [strokes, draw] = useState<Stroke[]>([]);
  const box = captureBox(type, shape);
  const manage = !!scanner?.can.manage;

  const report = (error: unknown) => { if (lab().scanner === scanner) fail(error); };

  useEffect(() => {
    setOn(false);
    if (!scanner) return;
    const leave = () => void stopCapture(scanner).catch(report);
    addEventListener('pagehide', leave);
    return () => {
      removeEventListener('pagehide', leave);
      leave();
    };
  }, [scanner]);

  useEffect(() => {
    if (!on || !scanner) return;
    setKept([]);
    startCapture(scanner, { shape, format, bits, quality }).then(setKept, error => {
      setOn(false);
      report(error);
    });
  }, [on, shape, format, bits, quality]);

  return <>
    <Panel>
      <div class="grid grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] gap-3">
        <Field label="Type"><select value={type} onChange={event => setType(Number(event.currentTarget.value) as PatternType)}>
          {TYPES.map(one => <option key={one} value={one}>{one}</option>)}
        </select></Field>
        <Field label="Shape"><select value={shape} onChange={event => { setShape(event.currentTarget.value as Shape); draw([]); }}>
          {Object.keys(SHAPES).map(one => <option key={one}>{one}</option>)}
        </select></Field>
        <Field label="Format"><select value={format} onChange={event => setFormat(Number(event.currentTarget.value) as CaptureOptions['format'])}>
          {FORMATS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select></Field>
        {format === 1
          ? <Field label={`Quality ${quality}`}><input type="range" min="5" max="100" step="5" value={quality} onChange={event => setQuality(Number(event.currentTarget.value))} /></Field>
          : <Field label="Depth"><select value={bits} onChange={event => setBits(Number(event.currentTarget.value))}>
            {BITS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select></Field>}
      </div>
      <Pad box={box} strokes={strokes} draw={draw} />
      <Actions>
        {!cradle() && <button class={on ? undefined : 'main'} aria-pressed={on} disabled={!manage}
          onClick={() => { setOn(!on); if (on) void stopCapture(scanner!).catch(report); }}>Signature capture</button>}
        <button disabled={!strokes.length} onClick={() => draw([])}>Clear</button>
        <button onClick={() => print()}>Print</button>
        <TraceButton scans />
        <small>The trace holds the captured picture</small>
      </Actions>
      {scanner && cradle() && <div class="grid justify-items-start gap-3">
        <p class="font-semibold text-warn">Behind a cradle, signature capture is switched with a barcode</p>
        <Actions>
          {settingById(93)!.options!.map(({ value, label }) => <button key={value} aria-pressed={code === value} onClick={() => setCode(code === value ? undefined : value)}>{label}</button>)}
        </Actions>
        {code !== undefined && <Barcode text={settingById(93)!.options!.find(one => one.value === code)!.code!} setting />}
      </div>}
      {on && kept.length > 0 && <p class="font-semibold text-warn">Not taken: {kept.map(id => settingById(id)?.name ?? id).join(', ')}</p>}
    </Panel>
    <Sheet type={type} shape={shape} box={box} strokes={strokes} />
  </>;
}
