import { CURRENCIES } from '../shared/money.js';

const COMMON = ['USD', 'EUR', 'GBP', 'CAD', 'JPY'];

interface Props {
  value: string;
  onChange: (currency: string) => void;
  /** Shows that no currency is chosen yet. */
  optional?: boolean;
}

export function CurrencySelect({ value, onChange, optional = false }: Props) {
  const others = CURRENCIES.filter((code) => !COMMON.includes(code));
  const all = [...COMMON, ...others, ...(value && !COMMON.includes(value) && !others.includes(value) ? [value] : [])];
  return (
    <select aria-label="Currency" value={value} onChange={(event) => onChange(event.currentTarget.value)}>
      {optional && <option value="">Currency</option>}
      {all.map((code) => (
        <option key={code} value={code}>
          {code}
        </option>
      ))}
    </select>
  );
}
