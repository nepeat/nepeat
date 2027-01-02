import type { Provider } from './settings.js';
import type { Queries } from './storage.js';

/** How a login of a household's own provider is stored. An earlier version knows no such provider and refuses it. */
export const householdIssuer = (household: number, issuer: string) => `household:${household}:${issuer}`;

/** For a login `l`. One whose provider has not said for too long that the person may come in does not count. One of a household's own provider counts only while that provider is on and is still the same. */
export const LOGIN_COUNTS = `NOT EXISTS (SELECT 1 FROM login_checks k WHERE k.login_id = l.id AND k.paused_at IS NOT NULL) AND (l.only_household_id IS NULL OR EXISTS (
  SELECT 1 FROM household_sign_in w WHERE w.household_id = l.only_household_id AND w.enabled_at IS NOT NULL
    AND l.issuer = 'household:' || w.household_id || ':' || w.issuer))`;

/** A login of the site counts while its provider is in the settings. The query has asked about the others. */
export const isConfigured = ({ issuer, only }: { issuer: string; only: number | null }, providers: readonly Provider[]) =>
  only !== null || providers.some(({ key }) => key === issuer);

/** Ends what came in through it. Its logins stay, for when it is on again. */
export async function turnOff(db: Queries, household: number) {
  const was = await db.first('UPDATE household_sign_in SET enabled_at = NULL, tested_revision = NULL WHERE household_id = ? AND enabled_at IS NOT NULL RETURNING household_id', household);
  await db.run('UPDATE household_sign_in SET tested_revision = NULL WHERE household_id = ?', household);
  await db.run('DELETE FROM sessions WHERE login_id IN (SELECT id FROM logins WHERE only_household_id = ?)', household);
  await db.run(
    'UPDATE assistant_tokens SET revoked_at = ? WHERE revoked_at IS NULL AND login_id IN (SELECT id FROM logins WHERE only_household_id = ?)', Date.now(), household,
  );
  return was !== undefined;
}

/** Whoever set it may control it, and would keep a way in after leaving. */
export async function turnOffIfSetBy(db: Queries, household: number, person: number) {
  if (await db.first('SELECT 1 FROM household_sign_in WHERE household_id = ? AND changed_by = ?', household, person)) await turnOff(db, household);
}

/** An earlier version leaves the logins of people who are no longer members, and the provider of somebody who is no longer an owner. */
export async function sweepLogins(db: Queries) {
  await db.run(
    `DELETE FROM logins WHERE only_household_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM members m WHERE m.household_id = logins.only_household_id AND m.user_id = logins.user_id)`,
  );
  const left = await db.all<{ household: number }>(
    `SELECT household_id AS household FROM household_sign_in w WHERE enabled_at IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM members m JOIN households h ON h.id = m.household_id AND h.closed_at IS NULL
                     WHERE m.household_id = w.household_id AND m.user_id = w.changed_by AND m.role = 'owner') ORDER BY household_id`,
  );
  for (const { household } of left) await turnOff(db, household);
}
