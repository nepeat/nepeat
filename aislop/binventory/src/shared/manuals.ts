import { z } from 'zod';
import { idInput } from './inputs.js';
import type { Product, Thing } from './types.js';

export const manualLink = z.strictObject({
  manual: idInput,
  target: z.union([z.strictObject({ thing: idInput }), z.strictObject({ product: z.int().positive() })]),
  linked: z.boolean(),
});

export type ManualLink = z.input<typeof manualLink>;

export interface ManualLinks {
  manuals?: Thing[];
  typeManuals?: Thing[];
  belongsTo?: { products: Product[]; things: Thing[] };
}
