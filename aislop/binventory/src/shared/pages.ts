export const PAGE_SIZE = 300;
export const PAGES_HEADER = 'x-list-pages';

export interface Page<T> {
  rows: T[];
  total: number;
}
