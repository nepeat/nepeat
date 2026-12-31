import { z } from 'zod';
import { pieceLabel } from './amazon.js';
import { idInput, lot, quantityInput, thingInput } from './inputs.js';
import type { Reference } from './types.js';
import { unitKey } from './units.js';

const target = z.strictObject({
  line: z.number().int().positive(),
  parent: idInput,
  version: z.string().length(64),
});
const isNumber = (text: string) => !text.includes('\0') && unitKey(text) !== '';

export const flowInput = z.discriminatedUnion('as', [
  target.extend({
    as: z.literal('asset'),
    serialNumber: thingInput.shape.serialNumber.unwrap().refine((text) => !text || (isNumber(text) && !pieceLabel(text)), 'Scan a serial number for this unit.'),
    identifiers: thingInput.shape.identifiers.unwrap().refine((numbers) => numbers.every(isNumber), 'Check the other unit numbers.')
      .transform((numbers) => numbers.map((text) => pieceLabel(text)?.identifier ?? text)),
    link: idInput.optional(),
  }).refine(({ serialNumber, identifiers }) => serialNumber || (identifiers.length === 1 && pieceLabel(identifiers[0]!)), 'Scan a serial number or a piece label.'),
  target.extend({
    as: z.literal('consumable'),
    quantity: quantityInput.min(1),
    received: z.number().int().nonnegative().optional(),
    foodLot: lot.omit({ quantity: true }).optional(),
  }),
]);
export const undoFlowInput = z.strictObject({ requestId: z.uuid() });

export type FlowInput = z.input<typeof flowInput>;
export type FlowResult = {
  status: 'received' | 'restocked' | 'linked' | 'duplicate' | 'existing';
  thing: Reference;
  parent: Reference | null;
  serialNumber: string;
  quantity: number;
};
