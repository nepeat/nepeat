import { z } from 'zod';
import { readAddressed } from '../shared/codes.js';
import { nameInput, thingPatch } from '../shared/inputs.js';
import type { Proposal } from '../shared/suggestions.js';
import { batch, code, explainArguments, page, tool } from './assistant-tool.js';
import { fail } from './context.js';
import { listFiles } from './files.js';
import { propose, skipSuggestion, suggestionPage } from './suggestions.js';
import { findNamed, namedId } from './things.js';

const list = tool('suggestions', 'read', 'List open suggestions, optionally for one code. Only on request, use edit or move to make the change, or suggest with skip and the suggestion ID to silence that value.', z.strictObject({
  code: code.optional(), ...page,
}), async ({ actor: { db } }, { code, offset }) => ({
  data: await suggestionPage(db, offset, code && await namedId(db, code)),
}));

const item = z.strictObject({
  code, reason: z.string().trim().min(1).max(200),
  name: nameInput.min(1).optional(),
  binColor: thingPatch.shape.binColor, binLook: thingPatch.shape.binLook,
  to: code.optional().describe('Destination code for an asset, a whole supply or a bin. Use a drawer or slot code directly. A case code means loose in the case.'),
  label: z.enum(['design', 'code', 'illegible', 'name']).optional().describe('Why a new label is needed. Never prints.'),
  photo: z.string().trim().min(1).max(200).optional().describe('Name of a photo already attached to this thing, not an upload handle.'),
}).refine(({ name, binColor, binLook, to, label }) =>
  [name, binColor !== undefined || binLook !== undefined, to, label].filter(Boolean).length === 1,
  'Give one of name, binColor and/or binLook, to, or label.');

const { $schema: _, ...itemSchema } = z.toJSONSchema(item, { io: 'input', target: 'draft-7' });
const checked = z.unknown().transform(raw => item.safeParse(raw)).meta(itemSchema);
const suggest = tool('suggest', 'suggest',
  'For a requested change use edit or move; matching suggestions retire automatically. If you notice something unasked, quietly leave it for review without interrupting. Each item: code, short reason and one of name, binColor and/or binLook, to (move an item or bin, entire quantity for consumables), label. Or give skip alone with an ID from suggestions, only when asked. Immediate, safe to repeat, no preview, key or digest. Never applies changes or prints.',
  z.strictObject({ items: batch(checked).optional(), skip: z.uuid().optional() }),
  async ({ actor }, { items, skip }) => {
    if (skip && !items) {
      await skipSuggestion(actor, skip);
      return { data: { skipped: skip } };
    }
    if (!items || skip) throw fail(400, 'Give items or skip, not both.');
    const proposals: Proposal[] = [];
    const results = [];
    const ids = new Map<string, string | undefined>();
    async function resolve(code: string) {
      const key = readAddressed(code)!;
      if (!ids.has(key)) ids.set(key, (await findNamed(actor.db, key))?.id);
      return ids.get(key);
    }
    for (const entry of items) {
      if (!entry.success) {
        results.push({ status: 'not possible', why: explainArguments(entry.error) });
        continue;
      }
      const { code, reason, name, binColor, binLook, to, label, photo } = entry.data;
      const thing = await resolve(code);
      const destination = to && await resolve(to);
      if (!thing || (to && !destination)) {
        results.push({ code, status: 'not possible', why: !thing ? 'Thing not found' : 'Place not found' });
        continue;
      }
      const base: Pick<Proposal, 'thing' | 'source' | 'reason' | 'picture'> = { thing, reason, source: actor.assistant! };
      if (photo) {
        const files = (await listFiles(actor.db, thing)).filter(file => file.kind === 'photo' && file.name === photo);
        if (files.length !== 1) {
          results.push({ code, status: 'not possible', why: 'No unique photo with that name on this thing' });
          continue;
        }
        base.picture = { photo: files[0]!.id, box: [[0, 0], [1, 0], [1, 1], [0, 1]] };
      }
      const proposal: Proposal = name ? { ...base, kind: 'name', value: name }
        : destination ? { ...base, kind: 'place', value: destination }
        : label ? { ...base, kind: 'label', value: label }
        : { ...base, kind: 'bin', value: { binColor, binLook } };
      results.push({ code, kind: proposal.kind, index: proposals.length });
      proposals.push(proposal);
    }
    const outcomes = await propose(actor, proposals);
    return { data: { results: results.map(row => row.index === undefined ? row : { code: row.code, kind: row.kind, ...outcomes[row.index] }) } };
  });

export const suggestionTools = [list, suggest];
