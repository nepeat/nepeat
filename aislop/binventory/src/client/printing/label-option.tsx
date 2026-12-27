import { useEffect, useState } from 'preact/hooks';
import type { LabelLength } from '../../shared/printing.js';
import { codeOf } from '../../shared/codes.js';
import type { ThingType } from '../../shared/types.js';
import { api } from '../api.js';
import { useLoad, useSaved } from '../hooks.js';
import { Problem } from '../ui.js';
import { LabelDesign, useLabelLength } from './label.js';
import type { LabelContent } from './picture.js';

const NEVER: Record<ThingType, boolean> = { location: false, bin: false, asset: false, consumable: false };
const DRAW_AFTER = 150;

/** The server makes the ID while it saves, so the picture shows this one. */
const EXAMPLE = 'k7f3qx';

type Unsaved = Omit<LabelContent, 'code'> & { tier: number | null };

/** The checkbox for printing the label of something that is being added. This device remembers it for each kind of thing. */
export function useLabelOption(thing: Unsaved, count = 1) {
  const [wanted, save] = useSaved('print-added', NEVER);
  const [length, setLength] = useLabelLength();
  const isWanted = wanted[thing.type];
  const panel = (
    <>
      <div class="ticks">
        <label>
          <input type="checkbox" checked={isWanted} onChange={() => save({ ...wanted, [thing.type]: !isWanted })} />
          <span>{count === 1 ? 'Print its label' : `Print all ${count} labels, also for the levels`}</span>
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
  const { data, error } = useLoad(api.session, []);
  const text = useSettled(thing.name, thing.assetTag);
  const label = { ...text, type: thing.type, code: codeOf({ ...thing, id: EXAMPLE }) };
  return (
    <>
      <LabelDesign label={label} publicUrl={data?.publicUrl} length={length} onLength={onLength} />
      <p>
        <small>{label.code} is an example. The real code is made on saving.</small>
      </p>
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
