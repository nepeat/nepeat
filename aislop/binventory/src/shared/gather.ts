import { z } from 'zod';
import { idInput, loanTerms } from './inputs.js';
import type { Thing } from './types.js';

export const gatherAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('nothing') }),
  z.strictObject({ kind: z.literal('move'), to: idInput }),
  loanTerms.extend({ kind: z.literal('lend') }),
  z.strictObject({ kind: z.literal('in_use') }),
  z.strictObject({ kind: z.literal('for_sale') }),
]);

export type GatherAction = z.input<typeof gatherAction>;
export type Gathered = { thing: Thing; quantity: number };
export type GatherPreview = { version: string; lines: string[] };
