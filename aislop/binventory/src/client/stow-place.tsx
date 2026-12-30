import { useState } from 'preact/hooks';
import { holderProblem } from '../shared/move.js';
import { fullName, nameOfPlace } from '../shared/names.js';
import { isUsedUp, type Thing } from '../shared/types.js';
import { api } from './api.js';
import { ThingPicker } from './finder.js';
import { useLoad } from './hooks.js';
import { Names } from './ui.js';

/** Where something goes that was used up: into the place where somebody is stowing, or else its last one is offered first. */
export function useStowPlace(thing: Thing, into?: Thing) {
  const isBack = isUsedUp(thing);
  const last = thing.path.at(-1);
  // It may be lent by now, or hold nothing any more.
  const { data } = useLoad(async () => (isBack && !into && last ? (await api.detail(last.id)).thing : null), [last?.id]);
  const [chosen, setChosen] = useState<Thing>();
  const [isChoosing, setChoosing] = useState(false);
  const place = into ?? chosen;
  const isLast = !place && last !== undefined && !(data && holderProblem(data));
  const name = place ? fullName(place) : isLast ? nameOfPlace(thing.path) : undefined;
  const field = isBack && (
    <>
      <div class="mt-4 flex min-h-touch flex-wrap items-center justify-between gap-x-4 wrap-anywhere">
        <span>
          {name ? <>Into <b><Names text={name} /></b></> : 'No location recorded'}
          {isLast && <small class="block">Last place</small>}
        </span>
        {!into && (
          <button type="button" class="link" onClick={() => setChoosing(!isChoosing)}>
            {isChoosing ? 'Cancel' : name ? 'Change place' : 'Choose a place'}
          </button>
        )}
      </div>
      {isChoosing && (
        <ThingPicker
          places
          label="Code or name of the place"
          check={holderProblem}
          onPick={(picked) => {
            setChosen(picked);
            setChoosing(false);
          }}
        />
      )}
    </>
  );
  return { field, isChoosing, isChanged: chosen !== undefined, to: isBack ? place?.id ?? (isLast ? last.id : undefined) : undefined };
}
