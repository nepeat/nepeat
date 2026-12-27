import { readAddressed } from '../shared/codes.js';
import type { Queries } from './storage.js';
import { findNamed } from './things.js';

/** Where the query of an address names things. What someone searches for is not one of them. */
const NAMING = ['in', 'at', 'from', 'link', 'for', 'codes'];

/**
 * The same address with the code that each thing in it has today, or null when nothing changes. A label or a saved link
 * can have an old code, another prefix, capitals or a whole ID, and the app itself knows only one way to write them.
 */
export async function currentAddress(db: Queries, { pathname, searchParams }: URL): Promise<string | null> {
  let isOld = false;
  const update = async (text: string) => {
    const code = readAddressed(text);
    const today = code ? (await findNamed(db, code))?.code : undefined;
    if (!today || today === text) return text;
    isOld = true;
    return today;
  };
  const path = await Promise.all(pathname.split('/').map(update));
  const query = new URLSearchParams(searchParams);
  for (const name of NAMING) {
    const named = query.get(name);
    if (named) query.set(name, (await Promise.all(named.split(',').map(update))).join(','));
  }
  const local = path.join('/') + (query.size > 0 ? `?${query}` : '');
  return isOld && !local.startsWith('//') ? local : null;
}
