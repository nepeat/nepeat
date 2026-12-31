import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { pieceLabel } from '../shared/amazon.js';
import { readAddressed } from '../shared/codes.js';
import { placedName } from '../shared/names.js';
import { isUsedUp, type Thing } from '../shared/types.js';
import { isUnitNumberOf, unitKey } from '../shared/units.js';
import { fail, type Actor } from './context.js';
import { findNumbered } from './search.js';
import type { FileStore, Queries } from './storage.js';

export const id = z.int().positive();
export const code = z.string().trim().min(1).max(32)
  .refine((text) => readAddressed(text) !== null, 'That is not a code. Give one such as bin-k7f3qx, or its last six characters.');
export const page = { offset: z.int().min(0).max(100_000).default(0) };
export const photo = z.strictObject({ upload: z.uuid(), name: z.string().trim().min(1).max(200) });
export const batch = <T extends z.ZodType>(item: T) => z.array(item).min(1).max(50);
export const key = z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/).describe('Unique operation key. Reuse only to retry the same call.');
export const save = {
  save: z.boolean().default(false).describe('False previews and rolls back. True applies the changes and requires key.'),
  key: key.optional(),
  digest: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('The digest of the preview. Saves only if what the preview showed is still true.'),
};

type Issue = z.core.$ZodIssue;
const misfit = (issues: Issue[]) => issues.length + (issues.some(({ code }) => code === 'unrecognized_keys') ? 100 : 0);

/** Every problem with its place. Of several forms that something can have, the one that fits best. It repeats no values. */
function problemsAt(issue: Issue, before: PropertyKey[] = []): string[] {
  const path = [...before, ...issue.path];
  const [closest] = issue.code === 'invalid_union' && issue.message === 'Invalid input' ? issue.errors.toSorted((a, b) => misfit(a) - misfit(b)) : [];
  if (closest) return closest.flatMap((inner) => problemsAt(inner, path));
  return [path.length ? `${path.join('.')}: ${issue.message}` : issue.message];
}
export const explainArguments = (error: z.core.$ZodError) =>
  `Check the arguments. ${error.issues.flatMap((issue) => problemsAt(issue)).slice(0, 5).join('. ')}`.slice(0, 1000);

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

type Mode = 'read' | 'write' | 'upload' | 'scan' | 'suggest';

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

const day = (at: number) => new Date(at).toISOString().slice(0, 10);

/** Every place on the way to a thing, down to the compartment that it lies in. */
const stepsTo = ({ path, compartment }: Thing) => path.flatMap((node) => [...(node.compartment ? [node.compartment] : []), placedName(node)]).concat(compartment ?? []);

export const summary = (thing: Thing, url: string) => ({
  code: thing.code, name: thing.name, type: thing.type, url: `${url}/${thing.code}`, tags: thing.tags,
  ...(thing.notes?.some((note) => note.critical) && { critical: true }),
  ...(isUsedUp(thing)
    ? { place: null, path: [], usedUp: true, lastPlace: thing.path.at(-1)?.code ?? null, lastPath: thing.path.map(placedName) }
    : { place: thing.path.at(-1)?.code ?? null, path: stepsTo(thing) }),
  drawer: thing.drawer, drawerSize: thing.drawerSize, organizer: thing.organizer, toolbox: thing.toolbox, grid: thing.grid, compartment: thing.compartment,
  binLook: thing.binLook, hideWhenEmpty: thing.hideWhenEmpty, hidden: thing.hidden,
  state: thing.state, slot: thing.slot, estimate: thing.estimate, quantity: thing.quantity ?? undefined, level: thing.level ?? undefined,
  inside: thing.contentCount || undefined,
  ...(thing.loan && { lent: {
    to: thing.loan.borrower, since: day(thing.loan.since), due: thing.loan.due, count: thing.loan.remaining, home: thing.loan.home?.code,
    with: thing.loan.root.id === thing.id ? undefined : thing.loan.root.code,
  } }),
  ...(thing.sighting !== 'seen' && !isUsedUp(thing) && { missing: thing.sighting }),
});

/** Moving, taking or stowing something says that it was found. */
export const cleared = ({ sighting }: Thing) => sighting === 'seen' ? {} : { wasMissing: sighting };

/** Something new, with what a person checks before it is saved. */
export const entered = (thing: Thing, url: string) => ({
  ...summary(thing, url),
  notes: thing.notes,
  product: thing.product, barcode: thing.barcode || undefined,
  serialNumber: thing.serialNumber || undefined, assetTag: thing.assetTag || undefined,
  identifiers: thing.identifiers.length ? thing.identifiers : undefined, lots: thing.lots,
});

/** Where something is and how much is left, for the basis of a change. */
export const situation = ({ id, path, state, sighting, quantity, estimate, level, lots, drawer, organizer, toolbox, grid, compartment }: Thing) =>
  [id, path.map((node) => [node.id, node.drawer, node.compartment]), state, sighting, quantity, level, lots, drawer, organizer, toolbox, grid, compartment, estimate];

/** An old way to keep a factory login, from before it had its own fields. */
export const holdsLogin = (description: string) => /ilo factory defaults,/i.test(description);

export const describe = (thing: Thing, url: string) => ({
  ...summary(thing, url),
  description: holdsLogin(thing.description) ? '' : thing.description,
  notes: thing.notes ?? [],
  product: thing.product, oneOffKind: thing.oneOffKind, serialNumber: thing.serialNumber, serialUnknown: thing.serialUnknown,
  identifiers: thing.identifiers, assetTag: thing.assetTag, barcode: thing.barcode, binColor: thing.binColor,
  elevation: thing.elevation, portable: thing.portable, holdsThings: thing.holdsThings, split: thing.split, look: thing.look,
  doors: thing.doors,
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
      if ((owners.get(plain) ?? item) !== item) {
        if (pieceLabel(text)) throw fail(409, 'The same piece is in this batch twice.');
        throw fail(409, `The number ${text} is on two of these. Check which one has it.`);
      }
      owners.set(plain, item);
      numbers.push(text);
    }
  }
  const match = await findNumbered(db, numbers);
  if (!match) return;
  const isOn = (text: string) => isUnitNumberOf(text, match) || [match.assetTag, match.barcode].some((own) => own.toLowerCase() === text.trim().toLowerCase());
  const number = numbers.find(isOn) ?? 'One of these numbers';
  if (pieceLabel(number)) throw fail(409, `This is the same piece as ${match.code}. Its label is already saved.`);
  throw fail(409, `${number} is already on ${match.code}. Check that before adding another.`);
}
