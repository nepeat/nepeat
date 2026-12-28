export const accountId = typeof document === 'undefined' ? undefined : document.documentElement.dataset['user'];

export const householdId = typeof document === 'undefined' ? undefined : document.documentElement.dataset['household'];

/** Where the admin pages are. The server tells only those who may open them. */
export const adminAddress = typeof document === 'undefined' ? undefined : document.documentElement.dataset['admin'];

export let multipleHomes = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-multiple');

export function setMultipleHomes(multiple: boolean) {
  multipleHomes = multiple;
}

export const forAccount = (key: string) => {
  const own = !accountId || accountId === '1' ? key : `user:${accountId}:${key}`;
  return !householdId || householdId === '1' ? own : `household:${householdId}:${own}`;
};

/** An address of the app without the household in it, which only the tab needs. */
export function withoutHousehold(address: string) {
  const url = new URL(address, location.href);
  if (url.searchParams.has('household')) url.searchParams.delete('household');
  return url;
}

export const inCurrentHousehold = (address: string) =>
  householdId ? `${address}${address.includes('?') ? '&' : '?'}household=${householdId}` : address;
