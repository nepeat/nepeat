import type { BinColor, Reference } from './types.js';
import type { Quad } from './rack-photo.js';

type Bin = { binColor?: BinColor | null; binLook?: 'ammo' | null };

export type ProposedChange =
  | { kind: 'bin'; value: Bin }
  | { kind: 'name'; value: string }
  | { kind: 'place'; value: string }
  | { kind: 'label'; value: 'design' | 'code' | 'illegible' | 'name' };

export type Proposal = ProposedChange & {
  thing: string;
  source: string;
  reason?: string;
  picture?: { photo: string; box: Readonly<Quad> };
};

export type Suggestion = Proposal & {
  id: string;
  at: number;
  version: string;
  current: Reference & Bin;
  from?: string;
  to?: string;
};

export interface SuggestionChoice {
  action: 'skip' | 'apply';
  items: Pick<Suggestion, 'id' | 'version'>[];
  undo?: string;
}
