export const accountId = typeof document === 'undefined' ? undefined : document.documentElement.dataset['user'];

export const householdId = typeof document === 'undefined' ? undefined : document.documentElement.dataset['household'];

export let multipleHomes = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-multiple');

export function setMultipleHomes(multiple: boolean) {
  multipleHomes = multiple;
}

export const forAccount = (key: string) => {
  const own = !accountId || accountId === '1' ? key : `user:${accountId}:${key}`;
  return !householdId || householdId === '1' ? own : `household:${householdId}:${own}`;
};

export const inCurrentHousehold = (address: string) =>
  householdId ? `${address}${address.includes('?') ? '&' : '?'}household=${householdId}` : address;
