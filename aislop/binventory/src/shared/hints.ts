import type { FileInfo, Thing } from './types.js';

export const HINT_LENGTH = 1000;

export interface Hint {
  revision: string;
  note: string;
  empty: boolean;
  at: number;
  actor: string;
  changed: boolean;
  photo: (FileInfo & { at: number; actor: string }) | null;
}

export interface HintMatch {
  thing: Thing;
  hint: Hint;
}

export interface HintInput {
  note: string;
  empty: boolean;
  at: number;
  base: string | null;
  keepPhoto: boolean;
  remove: boolean;
}
