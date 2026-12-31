/** Where an open page hears that something was saved. */
export const CHANGES_PATH = '/api/changes';

/** Says which open page saves something. That page knows already, so it is not told. */
export const PAGE_HEADER = 'x-page';
export const ATTRIBUTE_HISTORY_HEADER = 'x-attribute-history';
export const LOT_HISTORY_HEADER = 'x-lot-history';
export const SUBJECT_HISTORY_HEADER = 'x-subject-history';
export const DAY_HEADER = 'x-local-day';

/** What changed is not said. The page answers a ping, so that both sides notice a lost connection. */
export type ToPage = 'changed' | 'ping' | 'updated' | 'current';
