import { z } from 'zod';

export interface Membership {
  id: number;
  name: string;
  role: 'owner' | 'member';
}

const name = z.string().trim().min(1).max(80).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u, 'Use printable characters only.');

export const newHousehold = z.object({ name, country: name });

export const householdChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('rename'), ...newHousehold.shape }),
  z.strictObject({ action: z.literal('promote'), person: z.int().positive() }),
  z.strictObject({ action: z.literal('handover'), person: z.int().positive() }),
  z.strictObject({ action: z.literal('leave') }),
  z.strictObject({ action: z.literal('close'), name: z.string().min(1).max(80) }),
]);

export type HouseholdChange = z.infer<typeof householdChange>;
