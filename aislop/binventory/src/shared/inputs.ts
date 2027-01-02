import { z } from 'zod';
import { clearAsin } from './amazon.js';
import { amountError, shiftEstimate } from './amount.js';
import { ATTRIBUTE_TYPES } from './attributes.js';
import { isWholeId, readAddressed } from './codes.js';
import { isGrid, MAX_GRID_COLUMNS, MAX_GRID_ROWS, MAX_SLOTS } from './cases.js';
import { MAX_COLUMNS, MAX_ROWS } from './drawers.js';
import { MAX_KIND } from './kinds.js';
import { totalOf } from './lots.js';
import { DEFAULT_CURRENCY, isCurrency } from './money.js';
import { householdTagName, MAX_NAME } from './names.js';
import { BIN_COLORS, GONE_STATES, LEVELS, LOOKS, STATES, THING_TYPES } from './types.js';

/** A page that was open during an update shows this, with a button that reloads it and keeps what is typed. */
export const OUTDATED = 'Binventory was updated while this page was open. Reload it to go on.';

/** The server fills in an empty one. */
const name = z.string().trim().max(MAX_NAME);
const text = z.string().trim().max(4000);
const short = z.string().trim().max(200);
/** Pages from before the IDs send something else. */
const id = z.string().refine(isWholeId, OUTDATED);
const cents = z.number().int().min(0).max(1_000_000_000);
const estimate = z.string().max(60).transform((value) => shiftEstimate(value, 0))
  .pipe(z.string({ error: amountError }))
  .describe('Undated consumable only. More than N (">100") or inclusive range ("50-100"), instead of quantity.');
const quantity = z.number().int().min(0).max(1_000_000);
const date = z.iso.date();
const loanLine = z.string().trim().min(1).regex(/^[^\0\r\n]+$/);
export const loanTerms = z.strictObject({
  borrower: loanLine.max(100),
  member: z.int().positive().optional(),
  due: date.optional(),
  note: loanLine.max(500).optional(),
});
const currency = z.string().trim().toUpperCase().refine(isCurrency, 'That currency is not known');
export { currency as currencyInput, id as idInput, name as nameInput, quantity as quantityInput };

const line = short.transform((text) => text.replace(/\s+/g, ' '));
export const lot = z.strictObject({
  number: z.string().trim().max(100).regex(/^[^\0\r\n]*$/),
  date: z.union([z.literal(''), z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), date], 'Give a month or a day, such as 2027-05 or 2027-05-20, or an empty text')
    .refine((date) => !date || date >= '1900', 'Give the year with four digits.'),
  kind: z.enum(['best_by', 'use_by', 'expires']),
  quantity,
});
export const lotChange = z.strictObject({
  action: z.enum(['stow', 'take', 'discard', 'count']),
  lot,
  amount: quantity,
  to: id.optional(),
}).refine(({ action, amount }) => action === 'count' || amount > 0, 'Enter at least one.');
/** All of the lots are added, or none. Only for something that is used up, also when it did not have lots before. */
const lotRestock = z.strictObject({
  action: z.literal('restock'),
  food: z.boolean(),
  lots: z.array(lot).max(200).refine((lots) => totalOf(lots) > 0, 'Enter at least one.'),
  to: id.optional(),
});
export const lotInput = z.discriminatedUnion('action', [lotChange, lotRestock]);
export const disposal = z.strictObject({
  day: date,
  entries: z.tuple([z.strictObject({ id, path: z.array(id), lot, amount: quantity.min(1) })]),
});
export const restoration = z.strictObject({ events: z.array(z.number().int().positive()).min(1).max(2000) });
export type Disposal = z.input<typeof disposal>;
const numbers = <T extends z.ZodType<string, string>>(field: T) => z
  .array(field)
  .max(30)
  .transform((values) => values.filter(Boolean));
const retail = text.transform((value) => clearAsin(value) ?? value).pipe(short);
const partNumbers = numbers(retail.pipe(line)).default([]);

export const attributeName = z.strictObject({ name: line.pipe(z.string().min(1, 'Name is required').regex(/^[^\0]+$/)) });
export const attributeInput = attributeName.extend({ type: z.enum(ATTRIBUTE_TYPES) });
export const attributeRemoval = z.object({ things: z.number().int().nonnegative() });
const attributeValue = text.min(1).regex(/^[^\0]+$/);
const keepAnyway = z.boolean().optional().describe('Only after confirming a pairing code warning with the person.');
const attributes = z
  .array(z.union([
    z.object({ id: z.number().int().positive(), value: attributeValue.nullable(), keepAnyway }),
    attributeInput.extend({ value: attributeValue, keepAnyway }),
  ]))
  .max(100)
  .refine((edits) => new Set(edits.map((edit) => 'id' in edit ? edit.id : edit.name)).size === edits.length, 'Give each attribute only once');

export const productInput = z.object({
  version: z.string().length(64).optional(),
  vendor: line.default(''),
  name: line.pipe(z.string().min(1, 'Name is required')),
  model: line.default(''),
  partNumbers,
  /** Adds another one when there is one with this vendor, name and model already. The forms show that one first. */
  another: z.boolean().default(false),
});
export const productUpdate = productInput.extend({
  partNumbers: z.array(retail.pipe(line)).transform((values) => values.filter(Boolean)).default([]),
});
/** With an id, the part numbers are added to that product and the rest is ignored. */
const productChoice = z.union([
  z.object({ id: z.number().int().positive(), partNumbers }),
  productInput,
]);

/** Far more than any shelf has, so that a slip of the finger does not make hundreds of places. */
export const MAX_TIERS = 30;
export const MAX_SHELVES = 20;
const tiers = z.number().int().min(1, 'A shelf has at least one level').max(MAX_TIERS, `A shelf has at most ${MAX_TIERS} levels`);
const look = z.enum(LOOKS);
const doors = z.array(z.strictObject({ from: tiers, to: tiers })).max(MAX_TIERS)
  .describe('Built-in shelf doors. Each covers levels from–to inclusive, numbered from 1 at the bottom. Use [] for no doors.');

const loginValue = z.string().max(200).regex(/^[^\0\r\n]*$/, 'Use a single line');
const factoryLogin = z.object({
  username: loginValue.trim(),
  password: loginValue,
  hostname: loginValue.trim(),
});
export type FactoryLogin = z.output<typeof factoryLogin>;

const noteText = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\0]+$/)
  .refine((value) => !/ilo factory defaults,/i.test(value), 'Keep factory logins in the factory login fields.');
const noteFields = {
  text: noteText(4000),
  critical: z.boolean().default(false),
  ai: z.boolean().default(false),
  model: noteText(200).regex(/^[^\r\n]+$/).optional(),
};
const hasModel = ({ ai, model }: { ai: boolean; model?: string | undefined }) => ai === Boolean(model);
const modelRule = 'Give the model when AI is checked, and only then.';
export const MAX_NOTES = 25;
const newNote = z.strictObject(noteFields).refine(hasModel, modelRule);
const notes = z.array(newNote).max(MAX_NOTES).optional();
const noteId = z.int().positive();
export const noteItemsInput = z.union([
  z.strictObject({
    items: z.array(id).min(1).max(2000).refine((items) => new Set(items).size === items.length, 'Choose each item once.'),
    note: newNote,
  }),
  z.strictObject({ undo: z.array(z.strictObject({ id, event: noteId })).min(1).max(2000) }),
]);
export type NoteItemsInput = z.input<typeof noteItemsInput>;
export type UndoNotes = Extract<NoteItemsInput, { undo: unknown }>;
export const noteChange = z.union([
  z.strictObject({ ...noteFields, id: noteId.optional() }).refine(hasModel, modelRule),
  z.strictObject({ id: noteId, remove: z.literal(true) }),
  z.strictObject({ undo: noteId }),
]);
export type NoteChange = z.input<typeof noteChange>;

export const tagName = z.string().trim().min(1).max(80).regex(/^[^\0\r\n]+$/).transform(householdTagName);
const tags = z.array(tagName).max(100);

export const thingPatch = z
  .object({
    version: z.string().length(64),
    type: z.enum(THING_TYPES),
    name,
    description: text,
    portable: z.boolean(),
    hideWhenEmpty: z.boolean().describe('Hide an empty bin from lists until something goes inside. Its code still works.'),
    binColor: z.enum(BIN_COLORS).nullable(),
    binLook: z.literal('ammo').nullable().describe('An ammo case is an undivided bin. Null restores the ordinary bin drawing.'),
    elevation: short,
    holdsThings: z.boolean(),
    product: productChoice.nullable(),
    oneOffKind: line.pipe(z.string().max(MAX_KIND).regex(/^[^\s\0]+(?: [^\s\0]+)?$/, 'Use one or two words for the kind')).nullable(),
    serialNumber: short,
    identifiers: numbers(line),
    assetTag: short,
    addTags: tags,
    removeTags: tags,
    factoryLogin: factoryLogin.partial().nullable(),
    attributes,
    barcode: retail,
    food: z.boolean(),
    lots: z.array(lot).max(200).nullable(),
    purchaseDate: date.nullable(),
    priceCents: cents.nullable(),
    currency,
    seller: short,
    quantity: z.number().int().nonnegative().nullable(),
    estimate: estimate.nullable(),
    level: z.enum(LEVELS).nullable(),
    /** Only for a shelf. More are added on top, and the highest ones go first. */
    tiers,
    look,
    doors,
    levels: z.array(z.string().trim().max(32).refine((code) => !!readAddressed(code), 'Give a location code.')).min(1).max(MAX_TIERS)
      .describe('Convert a location into a shelf. List all its direct child location codes once, bottom to top. The levels cannot be moved separately afterwards.'),
  })
  .partial();
const layout = z.object({
  axis: z.enum(['across', 'deep']),
  steps: z.literal(7).optional(),
  cuts: z.array(z.number().int().min(1).max(6)).min(1).max(6)
    .refine((cuts) => cuts.every((cut, index) => index === 0 || cut > cuts[index - 1]!), 'Choose each divider once, in order.'),
}).refine(({ steps, axis, cuts }) => steps === 7 ? axis === 'deep' : cuts.every((cut) => cut >= 2 && cut <= 4), 'Choose a valid split.');
export const splitInput = z.object({
  version: z.string().length(64),
  split: layout.nullable(),
  into: z.string().optional(),
});
const organizer = z.array(z.strictObject({
  columns: z.int().min(1).max(MAX_COLUMNS),
  height: z.int().min(1).max(3),
})).min(1).max(MAX_ROWS);
const drawer = z.string().regex(/^(?:[A-Z][1-9]\d?|[1-9])$/, 'Use a drawer position such as B2, or the number of a case.');
const cell = z.string().regex(/^[A-Z][1-9]\d?$/, 'Use a compartment such as B4.');
const grid = z.strictObject({
  rows: z.int().min(1).max(MAX_GRID_ROWS),
  columns: z.int().min(1).max(MAX_GRID_COLUMNS),
  joined: z.array(z.string().regex(/^[A-Z][1-9]\d?:[A-Z][1-9]\d?$/)).max(MAX_GRID_ROWS * MAX_GRID_COLUMNS / 2).optional()
    .describe('Neighbors without a divider between them, as the first and last cell of the rectangle that they make, such as A1:A2.'),
}).refine(isGrid, 'Join only neighbors that make a rectangle, and each one once.').describe('Compartments of a case from above. Rows go from A at the back, columns from 1 at the left.');
const slots = z.int().min(1).max(MAX_SLOTS);
const toolbox = z.strictObject({ slots });
const newToolbox = z.strictObject({
  slots,
  grid: grid.optional().describe('Of every case that has none of its own. 3 rows of 6 without it.'),
  cases: z.array(z.strictObject({ name: name.default(''), grid: grid.optional() }).nullable()).max(MAX_SLOTS).optional()
    .describe('From the top down, null for an empty slot. Without it, every slot gets a case.'),
}).refine(({ slots, cases = [] }) => cases.length <= slots, 'There are more cases than slots.')
  .describe('A box with an open compartment on top and slots below for cases, which are made too.');
/** One of the three, or null for an ordinary bin again. */
export const organizerInput = z.object({
  version: z.string().length(64),
  organizer: organizer.nullable().optional(),
  toolbox: toolbox.nullable().optional(),
  grid: grid.nullable().optional(),
}).refine(({ organizer, toolbox, grid }) => [organizer, toolbox, grid].filter((each) => each !== undefined).length === 1, 'Give rows, slots or compartments.');
export const thingInput = thingPatch
  .omit({ version: true, tiers: true, look: true, doors: true, levels: true, addTags: true, removeTags: true })
  .extend({
    notes,
    tags: tags.optional(),
    name: name.default(''), parent: id.nullable().default(null), quantity: quantity.nullable().optional(),
    split: layout.optional(), organizer: organizer.optional().describe('Drawer rows top down, height 1–3. For a three-drawer tower give three rows with columns 1 and height 1.'),
    drawer: drawer.optional(),
    toolbox: newToolbox.optional(), grid: grid.optional(), compartment: cell.optional().describe('Where it lies in the case that it goes into, such as B4.'),
  });
/** One or more shelves that are the same, each with all of its tiers. */
export const shelvesInput = z.object({
  tags: tags.optional(),
  name: name.default(''),
  description: text.default(''),
  notes,
  parent: id.nullable().default(null),
  portable: z.boolean().default(false),
  look: look.default('steel'),
  doors: doors.optional(),
  tiers,
  count: z.number().int().min(1).max(MAX_SHELVES, `At most ${MAX_SHELVES} shelves at once`).default(1),
});

export const moveInput = z.object({
  from: id.nullable().optional(),
  fromDrawer: drawer.nullable().optional(),
  drawer: drawer.nullable().optional(),
  fromCompartment: cell.nullable().optional(),
  compartment: cell.nullable().optional(),
  swap: id.optional(),
  fromState: z.enum(STATES).optional(),
  to: id.nullable(),
  moveStationary: z.boolean().default(false),
});
/** Names the move by its time, which is when the place was last seen according to the answer to that move. */
export const undoMoveInput = z.object({ movedAt: z.number().int().positive() });
export const pickInput = z.union([
  z.object({ take: quantity.min(1), exact: z.literal(true).optional() }),
  z.object({ level: z.enum(LEVELS) }),
  z.object({ inUse: z.literal(true) }),
]);
/**
 * `to` is only for something that was used up. Without it, that goes back into its last place. With `counted` it gets a
 * quantity, also when it was only plenty, low or out before.
 */
export const restockInput = z.union([
  z.object({ add: quantity.min(1), to: id.optional(), counted: z.literal(true).optional() }),
  z.object({ level: z.enum(LEVELS), estimate: estimate.optional(), to: id.optional() }),
]);
/** How many somebody counted, and what the page said before: another number there means that somebody else was quicker. */
export const stockCount = z.strictObject({ count: quantity, was: z.union([quantity, z.string().max(60)]) });
/** Names what used it up by its time, which is when the thing was last seen according to the answer to that. */
export const undoUseInput = z.object({ usedAt: z.number().int().positive() });
/** Names the lots that brought it back in the same way. */
export const undoRestockInput = z.object({ stowedAt: z.number().int().positive() });
export const stockChanges = z.array(z.object({
  by: z.number().int().refine((by) => quantity.min(1).safeParse(Math.abs(by)).success),
  key: z.uuid(),
})).min(1).max(20);
export type StockChanges = z.input<typeof stockChanges>;
export const liquidateInput = z.object({
  state: z.enum(['for_sale', ...GONE_STATES, 'stored']),
  priceCents: cents.nullable().default(null),
  currency: currency.default(DEFAULT_CURRENCY),
  on: date.nullable().default(null),
});
const reviewedThing = z.object({
  parent: id.nullable(),
  state: z.enum(STATES),
  sighting: z.enum(['seen', 'unverified', 'lost']),
  lastSeenAt: z.number().int(),
});
const placed = z.object({ id, path: z.array(id) });
export const moveItemsInput = z.object({
  items: z.array(placed.extend(reviewedThing.omit({ parent: true }).shape)).min(1).max(300)
    .refine((items) => new Set(items.map(({ id }) => id)).size === items.length, 'Choose each item once.'),
  to: placed,
  compartment: cell.nullable().optional(),
});
export type MoveItemsInput = z.input<typeof moveItemsInput>;

export const countInput = z.object({
  startedAt: z.number().int().positive(),
  seen: z.array(id).max(2000),
  reviewed: z.record(id, reviewedThing).optional(),
});

export type ProductInput = z.input<typeof productInput>;
export type ProductChoice = z.input<typeof productChoice>;
export type ThingInput = z.input<typeof thingInput>;
export type SplitInput = z.input<typeof splitInput>;
export type OrganizerInput = z.input<typeof organizerInput>;
export type ThingPatch = z.input<typeof thingPatch>;
export type ShelvesInput = z.input<typeof shelvesInput>;
export type MoveInput = z.input<typeof moveInput>;
export type UndoMoveInput = z.input<typeof undoMoveInput>;
export type PickInput = z.input<typeof pickInput>;
export type StockCount = z.input<typeof stockCount>;
export type RestockInput = z.input<typeof restockInput>;
export type LiquidateInput = z.input<typeof liquidateInput>;
export type CountInput = z.input<typeof countInput>;
