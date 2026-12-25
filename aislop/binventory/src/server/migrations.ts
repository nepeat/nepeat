import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function pendingMigrations(directory: string, applied: number): { name: string; sql: string }[] {
  const names = readdirSync(directory)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  if (applied > names.length) throw new Error('The database was created by a newer version of binventory');
  return names.slice(applied).map((name) => ({ name, sql: readFileSync(join(directory, name), 'utf8') }));
}
