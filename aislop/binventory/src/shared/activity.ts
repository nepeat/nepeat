export const ACTIVITIES = {
  all: 'All activity',
  others: 'Other people',
  mine: 'My activity',
  added: 'Added',
  moves: 'Moves and stows',
  loans: 'Loans and returns',
  stock: 'Takes and refills',
  counts: 'Counts',
  disposal: 'Disposals and sales',
  edits: 'Attributes and colors',
} as const;

export type Activity = keyof typeof ACTIVITIES;

export function activityOf(query: string | null | undefined): Activity {
  return query && Object.hasOwn(ACTIVITIES, query) ? query as Activity : 'all';
}
