import { z } from 'zod';
import { gatherAction, type GatherAction } from './gather.js';
import { idInput, quantityInput } from './inputs.js';
import type { Thing } from './types.js';

const revision = z.number().int().positive();
export const pickName = z.string().trim().min(1).max(100);
export const pickAddition = z.strictObject({
  target: z.union([z.strictObject({ id: revision }), z.strictObject({ name: pickName })]),
  items: z.array(z.strictObject({ id: idInput, quantity: quantityInput.min(1) })).max(500),
});
export type PickAddition = z.infer<typeof pickAddition>;

export const pickChange = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('mark'), id: idInput, revision, quantity: quantityInput.nullable() }),
  z.strictObject({ kind: z.literal('remove'), id: idInput, revision }),
  z.strictObject({ kind: z.literal('close'), revision }),
  z.strictObject({ kind: z.literal('rename'), revision, name: pickName }),
  z.strictObject({ kind: z.literal('finish'), revision, action: gatherAction, version: z.string().min(1) }),
  z.strictObject({ kind: z.literal('undo'), revision }),
]);
export type PickChange = z.infer<typeof pickChange>;
export type PickMark = Extract<PickChange, { kind: 'mark' }>;

export interface PickSummary {
  id: number;
  name: string;
  creator: number;
  closedAt: number | null;
  entries: string[];
  gathered: number;
  total: number;
}

export interface PickEntry {
  id: string;
  name: string;
  thing: Thing | null;
  requested: number;
  gathered: number;
  markedBy: string | null;
  marker: number | null;
  markedAt: number | null;
  revision: number;
}

export interface PickFinish {
  action: GatherAction;
  lines: string[];
  actor: string;
  finisher: number;
  at: number;
  marks: { name: string; code: string; quantity: number; by: string; at: number }[];
}

export interface PickList {
  id: number;
  name: string;
  createdBy: string;
  creator?: number;
  createdAt: number;
  closedAt: number | null;
  revision: number;
  entries: PickEntry[];
  finishes: PickFinish[];
}
