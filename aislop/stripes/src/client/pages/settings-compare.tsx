import { Actions } from '@aislop/frontend/parts';
import { compare, defaults, valuesOf } from '../../settings/profiles.js';
import { IDENTITY_IDS, label, settingFor, type Values } from '../../settings/values.js';
import { filters } from '../parts.js';
import { modelOf, type State } from './settings-store.js';

export interface Sides {
  a: string;
  b: string;
}

export const NOW = 'now';
export const DEFAULTS = 'defaults';

export function Compare({ state, sides, choose, onApply }: { state: State; sides: Sides; choose: (sides: Sides) => void; onApply: (key: string) => void }) {
  const { profiles, values } = state;
  const choices = [
    ...(values ? [{ key: NOW, name: 'Scanner now' }] : []),
    { key: DEFAULTS, name: 'Defaults' },
    ...profiles,
  ];
  const pick = (key: string, other: string) => choices.some(one => one.key === key) ? key : choices.find(one => one.key !== other)?.key ?? DEFAULTS;
  const a = pick(sides.a, sides.b);
  const b = pick(sides.b, a);
  const profileOf = (key: string) => profiles.find(one => one.key === key);
  const model = profileOf(a)?.model || profileOf(b)?.model || modelOf(values);
  const side = (key: string): Values => {
    const profile = profileOf(key);
    if (profile) return valuesOf(profile);
    return key === NOW && values ? values : defaults(model);
  };
  // The scanner and the defaults hold far more than a profile does, so only a profile says what is missing.
  const rows = compare(side(a), side(b)).filter(row => !IDENTITY_IDS.has(row.id) && (row.a || profileOf(b)) && (row.b || profileOf(a)));
  const other = a === NOW ? b : b === NOW ? a : undefined;
  const nameOf = (key: string) => choices.find(one => one.key === key)!.name;
  const select = (which: keyof Sides, key: string) => <select aria-label={which === 'a' ? 'First' : 'Second'} value={key}
    onChange={event => choose({ a, b, [which]: event.currentTarget.value })}>
    {choices.map(one => <option key={one.key} value={one.key}>{one.name}</option>)}
  </select>;
  return <>
    <div class={filters}>{select('a', a)}{select('b', b)}</div>
    <Actions>
      <b>{rows.length} {rows.length === 1 ? 'difference' : 'differences'}</b>
      {other && profileOf(other) && <button disabled={state.writing} onClick={() => onApply(other)}>Apply {nameOf(other)}</button>}
    </Actions>
    {rows.length > 0 && <ul class="divide-y divide-line rounded-md bg-surface px-4 py-1">
      {rows.map(row => {
        const setting = settingFor(row.id);
        return <li key={row.id} class="grid grid-cols-2 gap-x-4 gap-y-1 py-3 wrap-anywhere wide:grid-cols-[2fr_1fr_1fr]">
          <span class="col-span-full flex min-w-0 flex-wrap items-baseline gap-2 wide:col-auto"><b>{setting.name}</b><small>{row.id}</small></span>
          {([[a, row.a], [b, row.b]] as const).map(([key, one], index) => <span key={index} class="grid min-w-0 content-start">
            <small>{nameOf(key)}</small>
            {one ? label(setting, one.value, one.type) : '—'}
          </span>)}
        </li>;
      })}
    </ul>}
  </>;
}
