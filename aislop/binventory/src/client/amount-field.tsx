import { useLayoutEffect, useRef } from 'preact/hooks';
import { rangeFields } from '../shared/amount.js';
import { Field } from './ui.js';

export function AmountField({ value, change }: { value: string; change: (value: string) => void }) {
  const high = useRef<HTMLInputElement>(null);
  const moveToHigh = useRef(false);
  useLayoutEffect(() => {
    if (moveToHigh.current) high.current?.focus();
    moveToHigh.current = false;
  }, [value]);
  const range = rangeFields(value);
  const more = value.trimStart().startsWith('>');
  const first = range?.[1] ?? (more ? value.trimStart().slice(1) : value);
  const choose = (mode: string) => change(mode === 'range' ? first + '-' : mode === 'more' ? '>' + first : first);
  const input = (text: string) => {
    if (/^\s*>|[-–]/.test(text)) {
      change(text);
      moveToHigh.current = /^\d+[-–]$/.test(text);
    } else change(range ? `${text}-${range[2]}` : more ? '>' + text : text);
  };
  return (
    <div class="grid grid-cols-[auto_minmax(0,1fr)] items-end gap-2 [&>.field]:m-0">
      <Field label="Amount">
        <select value={range ? 'range' : more ? 'more' : 'exact'} onChange={(event) => choose(event.currentTarget.value)}>
          <option value="exact">Exact</option>
          <option value="more">More than</option>
          <option value="range">Range</option>
        </select>
      </Field>
      <div class="flex min-w-0 gap-2 [&>.field]:m-0 [&>.field]:min-w-0 [&>.field]:flex-1">
        <Field label={range ? 'From' : 'Quantity'}>
          <input type="text" inputMode="numeric" autocomplete="off" value={first} onInput={(event) => input(event.currentTarget.value)} />
        </Field>
        {range && <Field label="To">
          <input ref={high} type="text" inputMode="numeric" autocomplete="off" value={range[2]}
            onInput={(event) => change(`${first}-${event.currentTarget.value}`)} />
        </Field>}
      </div>
    </div>
  );
}
