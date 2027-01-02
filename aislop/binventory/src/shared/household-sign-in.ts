import { z } from 'zod';

const text = (longest: number) => z.string().trim().min(1).max(longest).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u, 'Use printable characters only.');

const group = z.string().trim().max(200).regex(/^[^\p{C}\p{Zl}\p{Zp}]*$/u, 'Use printable characters only.');

export const householdSignInInput = z.strictObject({
  name: text(40),
  issuer: text(300),
  clientId: text(300),
  /** Left out, the saved one stays. */
  secret: z.string().trim().min(1).max(500).optional(),
  /** Everybody whom it lets in becomes a member. */
  isOpen: z.boolean(),
  /** In the claim `groups`. Empty for none: who has to have it to get in, and who may change everything. */
  group: group,
  writers: group,
});
export type HouseholdSignInInput = z.infer<typeof householdSignInInput>;

export interface HouseholdSignIn {
  provider: { name: string; issuer: string; clientId: string; isOpen: boolean; group: string; writers: string; state: 'untested' | 'tested' | 'on' } | null;
  /** Where it has to send people back to. */
  callback: string;
  /** Where people of the household sign in. */
  page: string;
  /** How many could not sign in any more without it. */
  onlyWay: number;
  assistants: string[];
  /** Where to sign in again before anything can be changed. */
  confirm: string | null;
}

/** Two removals can have the same name, because a name is free again after one. */
export interface RemovedPerson {
  name: string;
  at: number;
}
