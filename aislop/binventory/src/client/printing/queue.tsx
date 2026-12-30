import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { fullName, plainText } from '../../shared/names.js';
import type { PrinterTarget } from '../../shared/printers.js';
import type { ItemLabel, LabelLength } from '../../shared/printing.js';
import type { Thing } from '../../shared/types.js';
import { countLabels } from '../format.js';
import { Icon } from '../icons.js';
import { useReloadLoss } from '../reload.js';
import { Names } from '../ui.js';
import { LabelPicture, previewOf } from './label.js';
import type { LabelDesign } from './picture.js';

/** Long enough to notice a slip. */
const SHOWN_FOR = 8_000;

/** Takes labels out of the queue, and says so for a while with a way back. Only the choice changes, and nothing in the inventory. */
export function useRemoval(things: readonly Thing[], onTick: (things: readonly Thing[], isWanted: boolean) => void) {
  const queue = useRef<HTMLUListElement>(null);
  const undo = useRef<HTMLButtonElement>(null);
  /** The ID of the label that gets the focus next. */
  const next = useRef<string>(undefined);
  const [removed, setRemoved] = useState<readonly Thing[]>([]);
  const [isInUse, setInUse] = useState(false);
  const isEmpty = things.length === 0;
  const gone = removed.filter(({ id }) => !things.some((thing) => thing.id === id));
  useReloadLoss(gone.length > 0 && 'the option to undo removing labels from the queue');

  useEffect(() => {
    if (removed.length === 0 || isEmpty || isInUse) return;
    const timer = setTimeout(() => setRemoved([]), SHOWN_FOR);
    return () => clearTimeout(timer);
  }, [removed, isEmpty, isInUse]);
  useLayoutEffect(() => {
    if (next.current === undefined) return;
    const button = queue.current?.querySelector<HTMLElement>(`[data-label="${next.current}"] button`) ?? undo.current;
    next.current = undefined;
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: 'nearest' });
  });

  const remove = (thing: Thing) => {
    const at = things.indexOf(thing);
    next.current = (things[at + 1] ?? things[at - 1])?.id ?? '';
    setRemoved([...gone, thing]);
    onTick([thing], false);
  };
  const clear = () => {
    setInUse(false);
    setRemoved([]);
  };
  const message = gone.length > 0 && (
    <div class="flex items-center gap-3 pb-2 [--one-line:flex]" onFocusIn={() => setInUse(true)} onFocusOut={() => setInUse(false)}>
      <p class="m-0 min-w-0 flex-1 overflow-hidden whitespace-nowrap">
        <Names text={`Removed ${gone.length === 1 ? fullName(gone[0]!) : countLabels(gone.length)}`} />
      </p>
      <button
        ref={undo}
        type="button"
        onClick={() => {
          next.current = gone[0]!.id;
          clear();
          onTick(gone, true);
        }}
      >
        Undo
      </button>
    </div>
  );
  return { queue, remove, message, clear };
}

interface QueueProps {
  itemLabel?: ItemLabel;
  printer: PrinterTarget;
  things: readonly Thing[];
  publicUrl: string;
  length: LabelLength;
  designFor: (id: string) => LabelDesign;
  disabled: boolean;
  removal: Pick<ReturnType<typeof useRemoval>, 'queue' | 'remove'>;
}

/** Every label as it will be printed, in the order in which they come out. */
export const Queue = ({ printer, things, publicUrl, length, itemLabel, designFor, disabled, removal: { queue, remove } }: QueueProps) => (
  <ul class="labels mt-3 flex flex-wrap gap-x-5 gap-y-2" ref={queue}>
    {things.map((thing) => (
      <li key={thing.id} class="flex items-center gap-1" data-label={thing.id}>
        <LabelPicture class="mt-0 h-[5rem] w-auto" printer={printer} {...previewOf(thing, designFor(thing.id), itemLabel)} publicUrl={publicUrl} length={length} scale={0.5} />
        <button
          type="button"
          class="w-touch scroll-mt-4 scroll-mb-[12rem] bg-transparent p-0 text-quiet"
          title="Do not print it"
          aria-label={`Do not print the label of ${plainText(fullName(thing))}`}
          disabled={disabled}
          onClick={() => remove(thing)}
        >
          <Icon name="close" />
        </button>
      </li>
    ))}
  </ul>
);
