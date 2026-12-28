import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Thing } from '../shared/types.js';
import { isUnitNumberOf, unitKey } from '../shared/units.js';
import { fail, type Actor } from './context.js';
import { findNumbered } from './search.js';
import type { FileStore, Queries } from './storage.js';

export const id = z.int().positive();
export const code = z.string().trim().min(1).max(32);
export const page = { offset: z.int().min(0).max(100_000).default(0) };
export const photo = z.strictObject({ upload: z.uuid(), name: z.string().trim().min(1).max(200) });
export const batch = <T extends z.ZodType>(item: T) => z.array(item).min(1).max(50);
export const key = z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/).describe('Unique operation key. Reuse only to retry the same call.');
export const save = {
  save: z.boolean().default(false).describe('False previews and rolls back. True applies the changes and requires key.'),
  key: key.optional(),
  digest: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('The digest of the preview. Saves only if what the preview showed is still true.'),
};

export interface Answer {
  data: Record<string, unknown>;
  images?: string[];
  /** What the change starts from. A save with the digest of its preview is refused once this is different. */
  basis?: unknown;
}

export interface ToolContext {
  actor: Actor;
  files: FileStore;
  publicUrl: string;
  tokenId: number;
  upload: () => Promise<Record<string, unknown>>;
}

export interface Task {
  key?: string;
  save: boolean;
  args: Record<string, unknown>;
  cost: number;
  run: (context: ToolContext) => Promise<Answer>;
}

type Mode = 'read' | 'write' | 'upload' | 'scan';

export function tool<S extends z.ZodObject>(
  name: string, mode: Mode, description: string, schema: S, run: (context: ToolContext, args: z.output<S>) => Promise<Answer>,
) {
  const spec: Tool = {
    name, description,
    inputSchema: z.toJSONSchema(schema, { io: 'input', target: 'draft-7' }) as Tool['inputSchema'],
    annotations: { readOnlyHint: mode === 'read' || mode === 'scan', destructiveHint: false, openWorldHint: false },
  };
  return {
    spec, mode,
    parse(raw: Record<string, unknown>): Task {
      const args = schema.parse(raw);
      const count = Math.max(1, ...Object.values(raw).map((value) => Array.isArray(value) ? value.length : 0));
      const cost = mode === 'scan' ? 10 : name === 'labels' ? count * 3 : Math.max(2, count);
      return { key: typeof raw.key === 'string' ? raw.key : undefined, save: raw.save === true, args, cost, run: (ctx) => run(ctx, args) };
    },
  };
}

export const summary = (thing: Thing, url: string) => ({
  code: thing.code, name: thing.name, type: thing.type, url: `${url}/${thing.code}`,
  place: thing.path.at(-1)?.code ?? null, path: thing.path.map((node) => node.name),
  state: thing.state, slot: thing.slot, quantity: thing.quantity ?? undefined, level: thing.level ?? undefined,
  inside: thing.contentCount || undefined,
});

/** Where something is and how much is left, for the basis of a change. */
export const situation = ({ id, path, state, sighting, quantity, level, lots }: Thing) =>
  [id, path.map((node) => node.id), state, sighting, quantity, level, lots];

/** An old way to keep a factory login, from before it had its own fields. */
export const holdsLogin = (description: string) => /ilo factory defaults,/i.test(description);

export const describe = (thing: Thing, url: string) => ({
  ...summary(thing, url),
  description: holdsLogin(thing.description) ? '' : thing.description,
  product: thing.product, oneOffKind: thing.oneOffKind, serialNumber: thing.serialNumber, serialUnknown: thing.serialUnknown,
  identifiers: thing.identifiers, assetTag: thing.assetTag, barcode: thing.barcode, binColor: thing.binColor,
  elevation: thing.elevation, portable: thing.portable, holdsThings: thing.holdsThings, split: thing.split, look: thing.look,
  food: thing.food, lots: thing.lots, purchaseDate: thing.purchaseDate, priceCents: thing.priceCents, currency: thing.currency, seller: thing.seller,
});

type Numbered = { serialNumber?: string; identifiers?: string[]; assetTag?: string };

/** Refuses numbers that something else has, in the inventory or in the same batch. */
export async function noTwins(db: Queries, items: Numbered[]) {
  const owners = new Map<string, Numbered>();
  const numbers = [];
  for (const item of items) {
    for (const text of [item.serialNumber, item.assetTag, ...item.identifiers ?? []]) {
      const plain = text && unitKey(text);
      if (!plain) continue;
      if ((owners.get(plain) ?? item) !== item) throw fail(409, `The number ${text} is on two of these. Check which one has it.`);
      owners.set(plain, item);
      numbers.push(text);
    }
  }
  const match = await findNumbered(db, numbers);
  if (!match) return;
  const number = numbers.find((text) => isUnitNumberOf(text, match)) ?? 'One of these numbers';
  throw fail(409, `${number} is already on ${match.code}. Check that before adding another.`);
}
