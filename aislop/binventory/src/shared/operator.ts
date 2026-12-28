export type HouseholdAction = 'pause' | 'resume' | 'close' | 'restore';

export interface ManagedHousehold {
  id: number;
  name: string;
  state: 'open' | 'paused' | 'closed';
  restoreUntil: number | null;
  last: number | null;
  people: number;
  owners: string[];
  things: number;
  bytes: number;
  readings: number;
  dollars: number;
}

export interface AdminLand {
  enabled: boolean;
  households: ManagedHousehold[];
  people: { id: number; name: string; premium: boolean }[];
  invites: { id: number; expiresAt: number }[];
}
