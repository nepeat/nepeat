import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Provider = 'codex' | 'claude';
interface Worker { family: string; agent: Provider; model: string; version: string }
export const workers: readonly Worker[] = [
  { family: 'astra', agent: 'codex', model: 'gpt-6.2-astra', version: '6.2' },
  { family: 'sol', agent: 'codex', model: 'gpt-6.2-sol', version: '6.2' },
  { family: 'luna', agent: 'codex', model: 'gpt-6-luna', version: '6' },
  { family: 'mythos', agent: 'claude', model: 'claude-mythos-5-2', version: '5.2' },
  { family: 'fable', agent: 'claude', model: 'claude-fable-5-2', version: '5.2' },
  // A family's first entry is its default. Older versions stay selectable by number.
  { family: 'opus', agent: 'claude', model: 'claude-opus-5-6', version: '5.6' },
  { family: 'opus', agent: 'claude', model: 'claude-opus-5-5', version: '5.5' },
  { family: 'sonnet', agent: 'claude', model: 'claude-sonnet-5-6', version: '5.6' },
  { family: 'sonnet', agent: 'claude', model: 'claude-sonnet-5-5', version: '5.5' },
  { family: 'haiku', agent: 'claude', model: 'claude-haiku-5-5', version: '5.5' },
];
const providerWords: Record<string, Provider> = { claude: 'claude', anthropic: 'claude', codex: 'codex', gpt: 'codex', openai: 'codex' };
const label = (family: string) => family[0].toUpperCase() + family.slice(1);
export const workerFamilies = [...new Set(workers.map(w => w.family))].join(', ');
export const workerVocabulary = workers.map(w => label(w.family) + ' ' + w.version).join(', ');
export const workerProviders = [...new Set(workers.map(w => label(w.family) + ' (' + w.agent + ')'))].join(', ');
const unknownWorker = 'Unknown worker model. Ask which of ' + workerFamilies + ' to use.';

// Spoken and written requests name a family, optionally with its provider and
// version: "opus", "Opus 5.5", "Claude Opus 5.5", "claude-opus-5-5". A version
// must match exactly. Nothing falls back to a different model or version.
export function selectProjectModel(provider?: Provider, requested?: string): { agent: Provider; model?: string } {
  if (requested === undefined) return { agent: provider ?? 'codex' };
  const name = requested.trim().toLowerCase();
  if (!name || name.replace(/[a-z]+|\d+|[\s._-]+/g, '') !== '') throw new Error(unknownWorker);
  const words = name.match(/[a-z]+/g) ?? [];
  const numbers = name.match(/\d+/g) ?? [];
  const named = new Set(words.flatMap(word => providerWords[word] ? [providerWords[word]] : []));
  const families = words.filter(word => !providerWords[word]);
  const versions = families.length === 1 ? workers.filter(w => w.family === families[0]) : [];
  const worker = numbers.length ? versions.find(w => w.version === numbers.join('.')) ?? versions[0] : versions[0];
  if (!worker || named.size > 1) throw new Error(unknownWorker);
  const label = worker.family[0].toUpperCase() + worker.family.slice(1);
  if (numbers.length && numbers.join('.') !== worker.version) {
    throw new Error(`${label} is available only as version ${versions.map(w => w.version + ' (' + w.model + ')').join(' or ')}. Ask the caller before launching a different version.`);
  }
  for (const choice of [...named, provider]) {
    if (choice && choice !== worker.agent) {
      throw new Error(`${worker.family} belongs to ${worker.agent}. Clarify the conflicting provider before launching.`);
    }
  }
  return { agent: worker.agent, model: worker.model };
}

// The voice layer passes the caller's named worker as a structured field so it
// survives paraphrase and transcription noise in the free-text request.
export function workerAssignment(spoken?: string) {
  const name = spoken?.trim();
  if (!name) return undefined;
  try {
    const { agent, model } = selectProjectModel(undefined, name);
    return 'Caller-assigned worker model: ' + JSON.stringify(name) + ' (' + agent + '). ' +
      'If this request starts work, use start_project with model ' + JSON.stringify(model) + '.';
  } catch (error) {
    return 'The caller named worker model ' + JSON.stringify(name) + ', which could not be selected: ' +
      (error as Error).message + ' Ask the caller before launching any worker.';
  }
}

// Orca's terminal launch receipt confirms delivery. Its provider hook separately records
// the selected model. Match both the exact pane and its linked provider session.
export function observedProjectModel(agent: Provider, pane: string, sessionId: string,
  directory = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'orca', 'agent-hooks')): string | undefined {
  let identities: DatabaseSync | undefined;
  let status: DatabaseSync | undefined;
  try {
    identities = new DatabaseSync(join(directory, 'agent-identities.db'), { readOnly: true });
    status = new DatabaseSync(join(directory, 'last-status.db'), { readOnly: true });
    const row = status.prepare(`SELECT json_extract(value, '$.payload.model') AS model,
      json_extract(value, '$.providerSession.id') AS providerId
      FROM rows WHERE key = ? AND json_extract(value, '$.source') = ?
      AND json_extract(value, '$.paneKey') = ?
      AND json_extract(value, '$.hookEventName') NOT LIKE 'Subagent%'`).get('entry\0' + pane, agent, pane);
    if (typeof row?.model !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(row.model) ||
        typeof row.providerId !== 'string') return;
    const linked = identities.prepare(`SELECT 1 FROM provider_links WHERE execution_host = 'local'
      AND agent = ? AND provider_session_id = ? AND orca_session_id = ?`).get(agent, row.providerId, sessionId);
    if (linked) return row.model;
  } catch { /* Older hosts and workers still starting can return an unconfirmed model. */ }
  finally { status?.close(); identities?.close(); }
}
