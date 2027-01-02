import type { Membership } from './households.js';
import type { HouseholdInvite } from './types.js';

export const adminPages = {
  dashboard: '/admin',
  households: '/admin/households',
  people: '/admin/people',
  invites: '/admin/invite-codes',
  preview: '/admin/ux-preview',
  game: '/admin/ux-preview/game',
} as const;

export type HouseholdAction = 'pause' | 'resume' | 'close' | 'restore';

export interface ManagedHousehold {
  id: number;
  name: string;
  premium: boolean;
  /** Whether its owners may set a provider of their own. Left out where that is not possible. */
  ownSignIn?: boolean;
  state: 'open' | 'paused' | 'closed';
  restoreUntil: number | null;
  last: number | null;
  people: number;
  owners: string[];
  things: number;
  bytes: number;
  storageLimit: number | null;
  readings: number;
  dollars: number;
  /** What it spent of the monthly dollars that it does not share with others. */
  budget: { dollars: number; limit: number } | null;
}

export interface AdminOverview {
  /** Whether Claude is set up, or was used this month. */
  claude: boolean;
  households: ManagedHousehold[];
  people: number;
  sharedDollars: number;
  sharedLimit: number;
  readingLimit: number;
  recentMistypes: number;
}

export interface ManagedPerson {
  id: number;
  name: string;
  emails: string[];
  homes: Membership[];
  last: number | null;
}

export interface StartInvites {
  enabled: boolean;
  invites: HouseholdInvite[];
  total: number;
}
