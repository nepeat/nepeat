import type { TestApp } from './helpers.js';
import type { Home } from './crossing-data.js';

export const separate = [
  'arrivals', 'assistant_uploads', 'attributes', 'events', 'factory_logins', 'files', 'household_tags', 'identifiers',
  'loan_items', 'migrations', 'order_fees', 'order_files', 'order_lines', 'orders', 'part_numbers',
  'pending_files', 'pick_entries', 'pick_finishes', 'pick_lists', 'place_hints', 'print_computers', 'print_jobs',
  'printers', 'product_manuals', 'product_scans', 'products', 'rack_photos', 'return_checks', 'saved_requests', 'scripts', 'sent_invoices',
  'subject_events', 'suggestions', 'thing_attributes', 'thing_manuals', 'thing_tags', 'things', 'vendors',
];

export const shared = [
  'approvals', 'assistant_authorizations', 'assistant_clients', 'assistant_credentials', 'assistant_tokens', 'claude_calls', 'codes',
  'daemon_challenges', 'daemon_limits', 'daemon_pairings', 'daemon_proofs', 'daemon_tokens', 'household_sign_in', 'households', 'invalid_invite_codes',
  'invites', 'login_checks', 'logins', 'lookup_calls', 'members', 'print_daemons', 'product_lookups', 'removed_people', 'sessions', 'users',
];

export async function catalog({ db }: TestApp) {
  return db.all<{ schema: string; name: string; table: string; owned: boolean }>(
    `SELECT n.nspname AS schema, c.relname AS name, format('%I.%I', n.nspname, c.relname) AS "table",
            EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'household_id' AND NOT a.attisdropped) AS owned
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p', 'v', 'm') AND n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema'
     ORDER BY 1, 2`,
  );
}

export function snapshot({ db }: TestApp, tables: Awaited<ReturnType<typeof catalog>>, schema: string, home: Home) {
  const { household, userId, loginId } = home;
  const related: Record<string, string> = {
    households: `id = ${household}`,
    users: `id = ${userId}`,
    approvals: `user_id = ${userId}`,
    logins: `user_id = ${userId}`,
    sessions: `login_id = ${loginId}`,
    assistant_credentials: `token_id = ${home.assistantId}`,
    daemon_tokens: `daemon_id = ${home.station}`,
  };
  const queries = tables.flatMap(({ schema: owner, name, table, owned }) => {
    const where = owned ? `household_id = ${household}` : related[name];
    if (owner !== schema && !(owner === 'public' && where)) return [];
    return [`SELECT '${table}' AS name, md5(json_agg(t ORDER BY t::text)::text) AS digest
             FROM ${table} t ${owner === 'public' ? 'WHERE ' + where : ''}`];
  });
  return () => db.all<{ name: string; digest: string | null }>(queries.join(' UNION ALL ') + ' ORDER BY name');
}
