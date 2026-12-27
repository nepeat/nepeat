import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inject } from 'vitest';
import { render } from '../bench/scene.js';
import { toBmp } from './camera-feed.js';

/** A photo for a page to read, as a file. Each is drawn only once for all tests, because that takes a second. */
export async function photoOf(scene: Parameters<typeof render>[0]): Promise<string> {
  const directory = join(inject('photos'), createHash('sha256').update(JSON.stringify(scene)).digest('hex'));
  const path = join(directory, 'label.bmp');
  if (existsSync(path)) return path;
  const picture = toBmp(await render(scene));
  mkdirSync(directory, { recursive: true });
  const partial = join(directory, randomUUID());
  writeFileSync(partial, picture);
  try {
    // Never in place of a file that is there already: Chromium refuses to read a chosen file that has changed.
    linkSync(partial, path);
  } catch (error) {
    if (!existsSync(path)) throw error;
  }
  return path;
}
