export const accountId = typeof document === 'undefined' ? undefined : document.documentElement.dataset['user'];

export const forAccount = (key: string) => !accountId || accountId === '1' ? key : `user:${accountId}:${key}`;
