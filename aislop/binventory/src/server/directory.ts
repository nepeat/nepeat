import { createWriteStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { FileStore, StoredFile } from './storage.js';

const isMissing = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'ENOENT';

export async function openLocalFile(path: string): Promise<StoredFile> {
  const file = await open(path);
  const { size } = await file.stat();
  return { body: Readable.toWeb(file.createReadStream()) as ReadableStream<Uint8Array>, size };
}

export async function saveLocalFile(path: string, { body, size }: StoredFile): Promise<void> {
  const partial = `${path}.partial`;
  const target = createWriteStream(partial, { flush: true });
  try {
    await pipeline(Readable.fromWeb(body as NodeReadableStream), target);
    if (target.bytesWritten !== size) throw new Error(`expected ${size} bytes, received ${target.bytesWritten}`);
    await rename(partial, path);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

export function openDirectory(root: string): FileStore {
  return {
    async put(key, file) {
      const path = join(root, key);
      await mkdir(dirname(path), { recursive: true });
      await saveLocalFile(path, file);
    },
    async get(key) {
      try {
        return await openLocalFile(join(root, key));
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    delete: (key) => rm(join(root, key), { force: true }),
    async list(folder) {
      const names = await readdir(join(root, folder)).catch((error: unknown) => {
        if (isMissing(error)) return [];
        throw error;
      });
      return Promise.all(
        names.map(async (name) => ({ key: folder + name, savedAt: (await stat(join(root, folder, name))).mtimeMs })),
      );
    },
  };
}
