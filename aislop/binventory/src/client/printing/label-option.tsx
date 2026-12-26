import { useEffect, useState } from 'preact/hooks';
import type { LabelLength } from '../../shared/printing.js';
import { isPlaceType, type ThingType } from '../../shared/types.js';
import { api } from '../api.js';
import { useLoad, useSaved } from '../hooks.js';
import { Problem } from '../ui.js';
import { LabelDesign, useLabelLength } from './label.js';
import type { LabelContent } from './picture.js';

const NEVER: Record<ThingType, boolean> = { location: false, bin: false, asset: false, consumable: false };
const DRAW_AFTER = 150;

type Unsaved = Omit<LabelContent, 'code'>;

/** The checkbox for printing the label of something that is being added. This device remembers it for each kind of thing. */
export function useLabelOption(thing: Unsaved) {
  const [wanted, save] = useSaved('print-added', NEVER);
  const [length, setLength] = useLabelLength();
  const isWanted = wanted[thing.type];
  const panel = (
    <>
      <div class="ticks">
        <label>
          <input type="checkbox" checked={isWanted} onChange={() => save({ ...wanted, [thing.type]: !isWanted })} />
          <span>Print its label</span>
        </label>
      </div>
      {isWanted && <Design thing={thing} length={length} onLength={setLength} />}
    </>
  );
  return { panel, length: isWanted ? length : null };
}

interface DesignProps {
  thing: Unsaved;
  length: LabelLength;
  onLength: (length: LabelLength) => void;
}

function Design({ thing, length, onLength }: DesignProps) {
  const { data, error } = useLoad(async () => {
    const [{ publicUrl }, codes] = await Promise.all([api.session(), api.nextCodes()]);
    return { publicUrl, codes };
  }, []);
  const text = useSettled(thing.name, thing.assetTag);
  const label = data && { ...text, type: thing.type, code: isPlaceType(thing.type) ? data.codes.place : data.codes.item };
  return (
    <>
      <LabelDesign label={label} publicUrl={data?.publicUrl} length={length} onLength={onLength} />
      {label && (
        <p>
          <small>{label.code} is a guess. The final code is set on saving.</small>
        </p>
      )}
      <Problem text={error} />
    </>
  );
}

/** What was typed, once typing pauses. Drawing after every key would slow it down on a phone. */
function useSettled(name: string, assetTag: string) {
  const [settled, setSettled] = useState({ name, assetTag });
  useEffect(() => {
    const timer = setTimeout(() => setSettled({ name, assetTag }), DRAW_AFTER);
    return () => clearTimeout(timer);
  }, [name, assetTag]);
  return settled;
}
