import { z } from 'zod';

/** A member looks, moves, counts and lends. A writer changes everything else too, and an owner decides who is what. */
export type Role = 'owner' | 'writer' | 'member';
/** What an owner can give somebody who is not one. */
export const givenRole = z.enum(['member', 'writer']);
export type GivenRole = z.infer<typeof givenRole>;
export const WRITERS_ONLY = 'Only writers can do this.';

export interface Membership {
  id: number;
  name: string;
  role: Role;
}

const name = z.string().trim().min(1).max(80).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u, 'Use printable characters only.');

export const newHousehold = z.object({ name, country: name });

export const householdChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('rename'), ...newHousehold.shape }),
  z.strictObject({ action: z.literal('promote'), person: z.int().positive() }),
  z.strictObject({ action: z.literal('role'), person: z.int().positive(), role: givenRole }),
  z.strictObject({ action: z.literal('handover'), person: z.int().positive() }),
  z.strictObject({ action: z.literal('leave') }),
  z.strictObject({ action: z.literal('close'), name: z.string().min(1).max(80) }),
]);

export type HouseholdChange = z.infer<typeof householdChange>;
