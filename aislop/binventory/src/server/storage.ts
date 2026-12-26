export type SqlValue = string | number | null;

export interface Queries {
  all<T>(sql: string, ...values: SqlValue[]): Promise<T[]>;
  first<T>(sql: string, ...values: SqlValue[]): Promise<T | undefined>;
  run(sql: string, ...values: SqlValue[]): Promise<void>;
}

export interface Database extends Queries {
  kind: 'sqlite' | 'postgres';
  transaction<T>(work: (db: Queries) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export class DatabaseUnavailable extends Error {}

export const storable = (value: SqlValue) => (typeof value === 'string' ? value.replaceAll('\0', '\uFFFD') : value);

export interface StoredFile {
  body: ReadableStream<Uint8Array>;
  size: number;
}

export interface FileStore {
  put(key: string, file: StoredFile): Promise<void>;
  get(key: string): Promise<StoredFile | null>;
  delete(key: string): Promise<void>;
  /** The files in a folder, which is the first part of their keys with its slash. */
  list(folder: string): Promise<{ key: string; savedAt: number }[]>;
}
