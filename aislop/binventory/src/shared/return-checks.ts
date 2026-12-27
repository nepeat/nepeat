import { z } from 'zod';
import type { Arrival } from './orders.js';
import type { FileInfo, Thing } from './types.js';

export const returnCheckInput = z.object({
  arrival: z.number().int().positive(),
  version: z.string().length(64),
}).and(z.discriminatedUnion('result', [
  z.object({ result: z.enum(['untested', 'passed']) }),
  z.object({ result: z.literal('problem'), note: z.string().trim().min(1).max(300).regex(/^[^\r\n]+$/) }),
]));

export type ReturnCheckInput = z.infer<typeof returnCheckInput>;

export interface TestResult {
  result: ReturnCheckInput['result'];
  note: string | null;
  by: string | null;
  at: number | null;
}

export type TestUnit = Arrival & Pick<Thing, 'path' | 'state' | 'loan'> & {
  files?: FileInfo[];
};

export interface ReturnCheck extends TestResult {
  arrival: number;
  version: string;
  line: number;
  units: TestUnit[];
}

export interface ReturnOrder {
  id: number;
  seller: string | null;
  orderNumber: string | null;
  returnBy: string;
  checks: ReturnCheck[];
}
