import { hasSome } from './used-up.js';

/** Start with real contents, then carry occupancy up through opted-in bins and their dividers.
 * An ordinary child bin is itself a possession, even when empty. */
export const visibility = `WITH RECURSIVE marked AS (
    SELECT id, parent_id FROM things WHERE hide_when_empty = 1 AND removed_at IS NULL
  ), passages AS (
    SELECT id, parent_id FROM marked
    UNION ALL
    SELECT s.id, s.parent_id FROM things s JOIN marked m ON s.parent_id = m.id WHERE s.slot IS NOT NULL
  ), occupied(id) AS (
    SELECT p.id FROM passages p JOIN things c ON c.parent_id = p.id
    WHERE c.removed_at IS NULL AND c.state NOT IN ('sold', 'given_away', 'thrown_out') AND ${hasSome('c')}
      AND c.id NOT IN (SELECT id FROM passages)
    UNION
    SELECT p.parent_id FROM passages p JOIN occupied o ON o.id = p.id WHERE p.parent_id IS NOT NULL
  ), empty_bins AS (
    SELECT id, parent_id FROM marked WHERE id NOT IN (SELECT id FROM occupied)
  ), hidden AS (
    SELECT id FROM empty_bins
    UNION ALL
    SELECT s.id FROM things s JOIN empty_bins b ON s.parent_id = b.id WHERE s.slot IS NOT NULL
  )`;

export const visible = (alias: string) => `${alias}.id NOT IN (${visibility} SELECT id FROM hidden)`;
