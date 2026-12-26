import { api } from './api.js';

const OUTDATED = 'Binventory was updated while this page was open. Reload it to go on.';
const NOT_LOADED = 'A part of binventory could not be loaded. Reload the page to try again.';

/** The app is loaded in parts, and one of them is missing. Its message is for people. */
export class MissingPart extends Error {}

export const needsReload = (problem: string | undefined) => problem === OUTDATED || problem === NOT_LOADED;

/** Finds out why a part is missing, because the browser does not say. */
export async function explainMissingPart(): Promise<MissingPart> {
  try {
    await api.session();
  } catch (error) {
    return new MissingPart((error as Error).message);
  }
  const page = await fetch('/').then((response) => response.text(), () => '');
  return new MissingPart(page.includes(new URL(import.meta.url).pathname) ? NOT_LOADED : OUTDATED);
}

export const loadPart = <T>(load: () => Promise<T>): Promise<T> =>
  load().catch(async (error: unknown) => {
    console.error(error);
    throw await explainMissingPart();
  });
