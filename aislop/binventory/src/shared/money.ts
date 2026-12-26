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

export function parseMoney(text: string, currency: string): number | null {
  const value = Number(text.replace(/[^\d.+-]/g, ''));
  return /\d/.test(text) && Number.isFinite(value) ? Math.round(value * 10 ** currencyDigits(currency)) : null;
}
