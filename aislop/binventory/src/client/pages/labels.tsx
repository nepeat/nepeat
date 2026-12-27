import { isSame } from '../../shared/codes.js';
import { encodeLabel, labelAddress, layOut, SMALLEST_MODULE_MM } from '../../shared/label.js';
import { settle } from '../../shared/match.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { ThingPicker } from '../finder.js';
import { useAction, useLive, useLoad, useSaved } from '../hooks.js';
import { LabelPrinter } from '../printing/jobs.js';
import { labelOf } from '../printing/picture.js';
import { navigate } from '../router.js';
import { Choice, Field, isPlace, Notice, Problem, Section, useTitle } from '../ui.js';

const SIZES = [
  [62, 29],
  [57, 32],
  [50, 30],
  [40, 30],
  [89, 36],
  [100, 50],
] as const;
const SMALLEST = 12;
const LARGEST = 200;

const DEFAULTS = { width: 62, height: 29, paper: 'roll' as 'roll' | 'sheet' };

const encodeThing = (thing: Thing, publicUrl: string, codeSize: number) =>
  encodeLabel(labelAddress(publicUrl, thing.code), codeSize, isPlace(thing));

function QrCode({ data, size, label }: { data: boolean[][]; size: number; label: string }) {
  const path = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <svg class="qr" viewBox={`0 0 ${size} ${size}`} shape-rendering="crispEdges" role="img" aria-label={label}>
      <path d={path} />
    </svg>
  );
}

function Label({ thing, publicUrl, width, height }: { thing: Thing; publicUrl: string; width: number; height: number }) {
  const { tall, unit, codeSize } = layOut(width, height);
  const { data, size } = encodeThing(thing, publicUrl, codeSize);
  return (
    <div
      class={`label ${tall ? 'label-tall' : ''}`}
      style={{ width: `${width}mm`, height: `${height}mm`, '--unit': `${unit}mm`, '--code': `${codeSize}mm` }}
    >
      <QrCode data={data} size={size} label={thing.code} />
      <div>
        <strong>{thing.code}</strong>
        <span>{labelOf(thing).name}</span>
        {thing.assetTag && <small>{thing.assetTag}</small>}
      </div>
    </div>
  );
}

export function LabelsPage({ codes }: { codes: string | null }) {
  useTitle('Labels');
  const wanted = codes ? [...new Set(codes.split(','))] : [];
  const [settings, save] = useSaved('labels', DEFAULTS);
  const { data: session } = useLoad(api.session, []);
  const { data, error } = useLive(async () => {
    const labels = await Promise.all(wanted.map(async (code) => settle(code, await api.scan(code), { host: location.host })));
    const things = labels.filter((thing) => thing !== null);
    return { codes, things: things.length === wanted.length ? things : null };
  }, [codes]);
  const things = data?.codes === codes ? data.things : undefined;
  const { error: actionError, run } = useAction();
  const { width, height, paper } = settings;
  const usable = [width, height].every((side) => side >= SMALLEST && side <= LARGEST);
  const { codeSize } = layOut(width, height);
  const isTiny =
    usable &&
    session &&
    things?.some((thing) => encodeThing(thing, session.publicUrl, codeSize).moduleSize < SMALLEST_MODULE_MM);

  const choose = (next: string[]) =>
    navigate(next.length > 0 ? `/labels?codes=${[...new Set(next)].join(',')}` : '/labels', { replace: true });
  const chooseAll = () =>
    run(async () => {
      const { places } = await api.overview();
      choose([...wanted, ...places.filter(isPlace).map((place) => place.code)]);
    });
  const page = paper === 'roll' ? `size: ${width}mm ${height}mm; margin: 0` : 'margin: 10mm';

  return (
    <main class="labels-page">
      <style>{`@page { ${page} }`}</style>
      <div class="no-print">
        <h1>Print labels</h1>
        <ThingPicker
          label="Code or name to label"
          check={(thing) => (wanted.some((code) => isSame(code, thing.id)) ? { text: 'Already chosen.' } : null)}
          onPick={(thing) => choose([...wanted, thing.code])}
        />
        <div class="buttons">
          <button type="button" onClick={chooseAll}>
            Add every location and bin
          </button>
          {wanted.length > 0 && (
            <button type="button" onClick={() => choose([])}>
              Clear
            </button>
          )}
        </div>
        <Problem text={error ?? actionError} />
        {things === null && <Problem text="A label could not be matched. Clear the selection and choose the things to print." />}

        <LabelPrinter things={things ?? []} publicUrl={session?.publicUrl} />

        <Section title="Print dialog">
          <p>For any other printer. Choose the size of your labels.</p>
          <div class="pair">
            {(['width', 'height'] as const).map((side) => (
              <Field key={side} label={side === 'width' ? 'Width in mm' : 'Height in mm'}>
                <input
                  type="number"
                  inputMode="numeric"
                  min={SMALLEST}
                  max={LARGEST}
                  value={settings[side]}
                  onInput={(event) => save({ ...settings, [side]: Number(event.currentTarget.value) })}
                />
              </Field>
            ))}
          </div>
          <div class="presets">
            {SIZES.map(([presetWidth, presetHeight]) => (
              <button
                key={`${presetWidth}x${presetHeight}`}
                type="button"
                aria-pressed={width === presetWidth && height === presetHeight}
                onClick={() => save({ ...settings, width: presetWidth, height: presetHeight })}
              >
                {presetWidth} × {presetHeight}
              </button>
            ))}
          </div>
          <Choice
            label="Paper"
            value={paper}
            options={[
              ['roll', 'One label per page'],
              ['sheet', 'Many on a sheet'],
            ]}
            onChange={(next) => save({ ...settings, paper: next })}
          />
        </Section>
        {!usable && <Problem text={`Each side must be ${SMALLEST} to ${LARGEST} mm.`} />}
        {isTiny && <Notice tone="warn">At this size the QR code may be too small to scan. Use a larger label.</Notice>}
        {wanted.length === 0 && <p class="empty">Choose what to label.</p>}
      </div>

      {usable && session && things && things.length > 0 && (
        <>
          <div class={`labels labels-${paper}`}>
            {things.map((thing) => (
              <Label key={thing.id} thing={thing} publicUrl={session.publicUrl} width={width} height={height} />
            ))}
          </div>
          <div class="buttons no-print">
            <button type="button" class="wide" onClick={() => print()}>
              Print {things.length} {things.length === 1 ? 'label' : 'labels'} with the print dialog
            </button>
          </div>
        </>
      )}
    </main>
  );
}
