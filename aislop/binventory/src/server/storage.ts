export type SqlValue = string | number | null;

export interface Database {
  all<T>(sql: string, ...values: SqlValue[]): T[];
  first<T>(sql: string, ...values: SqlValue[]): T | undefined;
  run(sql: string, ...values: SqlValue[]): void;
  transaction<T>(work: () => T): T;
  copyTo(path: string): Promise<void>;
  close(): void;
}

export interface StoredFile {
  body: ReadableStream<Uint8Array>;
  size: number;
}

export interface FileStore {
  put(key: string, file: StoredFile): Promise<void>;
  get(key: string): Promise<StoredFile | null>;
  delete(key: string): Promise<void>;
}
