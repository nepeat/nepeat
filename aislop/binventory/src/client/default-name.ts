import { defaultName } from '../shared/names.js';
import { isPlaceType, type Product, type ThingType } from '../shared/types.js';
import { api } from './api.js';
import { useLoad } from './hooks.js';

/** What the server will call a thing whose name is left empty. The code of one that is not saved yet is a guess. */
export function useDefaultName(
  type: ThingType,
  product: Pick<Product, 'vendor' | 'name' | 'model'> | null,
  savedCode?: string,
  tier: number | null = null,
) {
  const { data: next } = useLoad(async () => (savedCode ? null : api.nextCodes()), [savedCode]);
  const code = savedCode ?? (isPlaceType(type) ? next?.place : next?.item);
  return { code, unnamed: code ? defaultName({ type, code, product, tier }) : '' };
}
