export const DEFAULT_CURRENCY = 'USD';
export const CURRENCIES = Intl.supportedValuesOf('currency');
const known = new Set(CURRENCIES);
export const isCurrency = (code: string) => known.has(code);

const formats = new Map<string, Intl.NumberFormat>();
function formatOf(currency: string): Intl.NumberFormat {
  let format = formats.get(currency);
  if (!format) formats.set(currency, (format = new Intl.NumberFormat('en-US', { style: 'currency', currency })));
  return format;
}

/** How many digits the smallest unit of a currency takes: 2 for dollars, 0 for yen. */
export const currencyDigits = (currency: string) => formatOf(currency).resolvedOptions().maximumFractionDigits ?? 2;

/** Amounts are whole numbers of the smallest unit of their currency, such as cents. */
export const formatMoney = (minor: number, currency: string) =>
  formatOf(currency).format(minor / 10 ** currencyDigits(currency));

export const moneyText = (minor: number | null, currency: string) =>
  minor === null ? '' : (minor / 10 ** currencyDigits(currency)).toFixed(currencyDigits(currency));

function roundedMinor(whole: string, fraction: string, digits: number, quantity: number): number | null {
  const scale = 10n ** BigInt(fraction.length);
  const scaled = BigInt(whole + fraction) * BigInt(quantity) * 10n ** BigInt(digits);
  const value = Number((scaled + scale / 2n) / scale);
  return Number.isSafeInteger(value) ? value : null;
}

export function receiptMinor(amount: number, currency: string, quantity = 1): number | null {
  const [whole, fraction = ''] = Math.abs(amount).toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 }).split('.');
  const value = roundedMinor(whole!, fraction, currencyDigits(currency), quantity);
  return value === null ? null : amount < 0 ? -value : value;
}

export function parseMoney(text: string, currency: string): number | null {
  const digits = currencyDigits(currency);
  if (text.length > 100) return null;
  let value = text.trim().replace(currency, '').trim().replace(/^\p{Sc}|\p{Sc}$/gu, '').trim();
  if (/^[+-]?\d{1,3}(?:\s\d{3})+(?:[.,]\d*)?$/.test(value)) value = value.replace(/\s/g, '');
  if (/^[+-]?\d{1,3}(?:\.\d{3})+,\d*$/.test(value)) value = value.replaceAll('.', '');
  if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(value) && !(digits === 3 && /^[+-]?\d+,\d{3}$/.test(value))) {
    value = value.replaceAll(',', '');
  }
  const parts = /^([+-]?)(\d*)(?:[.,](\d*))?$/.exec(value);
  if (!parts || (!parts[2] && !parts[3])) return null;
  const minor = roundedMinor(parts[2]!, parts[3] ?? '', digits, 1);
  return minor === null ? null : parts[1] === '-' ? -minor : minor;
}
