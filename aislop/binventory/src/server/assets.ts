import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { getMimeType } from 'hono/utils/mime';
import { openLocalFile } from './directory.js';
import type { FileStore } from './storage.js';

export const ASSET_CACHE = 'private, max-age=31536000, immutable';
const FOLDER = 'assets/';
const KEEP_FOR = 14 * 24 * 60 * 60 * 1000;

/**
 * Saves the files of this version, because its pages stay open after an update and still ask for them. Deletes those
 * that no running version has saved for two weeks.
 */
export async function keepAssets(store: FileStore, site: string): Promise<void> {
  const directory = join(site, 'assets');
  await Promise.all(
    (await readdir(directory)).map(async (name) => store.put(FOLDER + name, await openLocalFile(join(directory, name)))),
  );
  for (const { key, savedAt } of await store.list(FOLDER)) {
    if (Date.now() - savedAt > KEEP_FOR) await store.delete(key);
  }
}

/** A file of another version. */
export async function readKeptAsset(store: FileStore, name: string): Promise<Response | null> {
  const file = /^\w[\w.-]*$/.test(name) ? await store.get(FOLDER + name) : null;
  return (
    file &&
    new Response(file.body, {
      headers: {
        'content-type': getMimeType(name) ?? 'application/octet-stream',
        'content-length': String(file.size),
        'cache-control': ASSET_CACHE,
      },
    })
  );
}
