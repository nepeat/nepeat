import { useState } from 'preact/hooks';
import type { PackageField } from '../shared/label-values.js';
import { DATE_LABELS, lotKey, totalOf, wholeYear, type DateKind, type Lot } from '../shared/lots.js';
import { lotWarning } from './date-hint.js';
import { Field } from './ui.js';
import './lot-fields.css';

export const newLot = (food: boolean, quantity = 1): Lot => ({
  number: '', date: '', kind: food ? 'best_by' : 'expires', quantity,
});

export const packageValue = (lot: Lot, field: PackageField) =>
  field === 'lotNumber' ? lot.number : lot.date ? `${lot.kind}:${lot.date}` : '';

export function fillPackage(lot: Lot, field: PackageField, text: string, food: boolean): Lot {
  if (field === 'lotNumber') return { ...lot, number: text };
  const [kind, date = ''] = text.split(':');
  return { ...lot, kind: kind ? kind as DateKind : newLot(food).kind, date };
}

interface LotProps {
  lot: Lot;
  onChange: (lot: Lot) => void;
}

export function LotFields({ lot, onChange }: LotProps) {
  const [monthOnly, setMonthOnly] = useState(lot.date.length === 7);
  const [fullDate, setFullDate] = useState('');
  const month = lot.date.length === 7 || (monthOnly && lot.date.length !== 10);
  return (
    <div class="lot-fields">
      <Field label="Lot number">
        <input
          type="text"
          maxLength={100}
          autocomplete="off"
          spellcheck={false}
          placeholder="Optional"
          value={lot.number}
          onInput={(event) => onChange({ ...lot, number: event.currentTarget.value })}
        />
      </Field>
      <div class="lot-date">
        <Field label="Date type">
          <select value={lot.kind} onChange={(event) => onChange({ ...lot, kind: event.currentTarget.value as DateKind })}>
            {Object.entries(DATE_LABELS).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
          </select>
        </Field>
        <Field label="Date">
          <input
            type={month ? 'month' : 'date'}
            value={lot.date}
            min={month ? '1900-01' : '1900-01-01'}
            placeholder={month ? 'YYYY-MM' : 'YYYY-MM-DD'}
            pattern={month ? '[0-9]{4}-(0[1-9]|1[0-2])' : '[0-9]{4}-[0-9]{2}-[0-9]{2}'}
            onInput={(event) => {
              setMonthOnly(month);
              onChange({ ...lot, date: event.currentTarget.value });
            }}
            onBlur={() => {
              // While someone types, more digits can follow.
              const date = wholeYear(lot.date);
              if (date !== lot.date) onChange({ ...lot, date });
            }}
          />
        </Field>
        <label class="lot-precision">
          <input
            type="checkbox"
            checked={month}
            onChange={() => {
              setMonthOnly(!month);
              if (!month) setFullDate(lot.date);
              const previous = fullDate.slice(0, 7) === lot.date ? fullDate : '';
              onChange({ ...lot, date: month ? previous : lot.date.slice(0, 7) });
            }}
          />
          Month only
        </label>
      </div>
    </div>
  );
}

function LotQuantity({ lot, onChange }: LotProps) {
  const [typed, setTyped] = useState<string>();
  return (
    <Field label="Quantity">
      <input
        type="number"
        inputMode="numeric"
        min={0}
        max={1_000_000}
        required
        value={typed ?? lot.quantity}
        onInput={(event) => {
          const value = event.currentTarget.value;
          setTyped(value);
          if (value) onChange({ ...lot, quantity: Number(value) });
        }}
        onBlur={() => setTyped(undefined)}
      />
    </Field>
  );
}

interface LotsProps {
  lots: Lot[];
  food: boolean;
  onChange: (lots: Lot[]) => void;
  onRemoveFirst?: () => void;
  /** Says so when a date is past or soon. */
  warns?: boolean;
}

export function LotEditor({ lots, food, onChange, onRemoveFirst, warns = false }: LotsProps) {
  const [rows, setRows] = useState(() => lots.map(() => crypto.randomUUID()));
  const add = () => {
    setRows([...rows, crypto.randomUUID()]);
    onChange([...lots, newLot(food)]);
  };
  const remove = (index: number, next = lots) => {
    if (index === 0) onRemoveFirst?.();
    setRows(rows.filter((_, i) => i !== index));
    onChange(next.filter((_, i) => i !== index));
  };
  const first = new Map<string, number>();
  return (
    <div class="lot-editor">
      {lots.map((lot, index) => {
        const change = (next: Lot) => onChange(lots.map((each, i) => i === index ? next : each));
        const key = lotKey({ ...lot, number: lot.number.trim() });
        const same = first.get(key);
        if (same === undefined) first.set(key, index);
        const warning = warns && lotWarning(lot);
        return (
          <fieldset key={rows[index]}>
            <legend>Lot {index + 1}</legend>
            {lots.length > 1 && (
              <button type="button" class="link" aria-label={`Remove lot ${index + 1}`} onClick={() => remove(index)}>
                Remove
              </button>
            )}
            <div class="lot-entry">
              <LotQuantity lot={lot} onChange={change} />
              <LotFields lot={lot} onChange={change} />
            </div>
            {warning && <strong class={`lot-${warning.status}`}>{warning.text}</strong>}
            {same !== undefined && (
              <button type="button" class="wide" onClick={(event) => {
                if (!event.currentTarget.form?.reportValidity()) return;
                remove(index, lots.map((each, i) => i === same ? { ...each, quantity: each.quantity + lot.quantity } : each));
              }}>
                Combine lots {same + 1} and {index + 1} · {lots[same]!.quantity + lot.quantity} total
              </button>
            )}
          </fieldset>
        );
      })}
      <div class="lot-total">
        <strong aria-live="polite">Total: {totalOf(lots)}</strong>
        <button type="button" disabled={lots.length >= 200} onClick={add}>Add lot</button>
      </div>
    </div>
  );
}
