import type { Membership } from './households.js';

export const adminPages = {
  dashboard: '/admin-land',
  households: '/admin-land/households',
  people: '/admin-land/people',
  invites: '/admin-land/invite-codes',
} as const;

export type HouseholdAction = 'pause' | 'resume' | 'close' | 'restore';

export interface ManagedHousehold {
  id: number;
  name: string;
  premium: boolean;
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
}

export interface AdminLand {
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
  invites: {
    id: number;
    createdAt: number | null;
    expiresAt: number;
    canceledAt: number | null;
    usedBy: string | null;
  }[];
}
