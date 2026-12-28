import { useState } from 'preact/hooks';
import type { AssistantInput, AssistantQuestion } from '../../shared/assistants.js';
import { api } from '../api.js';
import { ago } from '../format.js';
import { useAction, useLive, useLoad } from '../hooks.js';
import { Choice, Field, PendingPage, Problem, Section, useTitle } from '../ui.js';
import { useKeptPlace } from '../wide/kept-place.js';
import './assistants.css';

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const accessNames = { look: 'Read only', change: 'Read/Write' };

export function ConnectPage() {
  useTitle('Connect an assistant');
  useKeptPlace();
  const ticket = location.hash.slice(1);
  const { data, error } = useLoad(() => api.assistantQuestion(ticket), [ticket]);
  if (!data) return <PendingPage error={error} />;
  return <Consent ticket={ticket} question={data} />;
}

function Consent({ ticket, question }: { ticket: string; question: AssistantQuestion }) {
  const [household, setHousehold] = useState(question.current);
  const [name, setName] = useState(question.name);
  const [access, setAccess] = useState<AssistantInput['access']>('look');
  const { busy, error, run } = useAction();
  const answer = (allow: AssistantInput | null) => run(async () => {
    const response = await api.answerAssistant(ticket, allow, household);
    location.replace(response.location);
  });

  return (
    <main class="consent">
      <div class="consent-card">
        <small><b>binventory</b> · Signed in as <bdi>{question.person}</bdi></small>
        <h1><bdi>{question.name}</bdi> wants to use your inventory</h1>
        <p>This name was supplied by the assistant, not verified by binventory.</p>
        <div class="consent-return">
          <small>After you allow, access goes to <strong><bdi>{new URL(question.redirectUri).host}</bdi></strong>.</small>
          <code dir="ltr">{question.redirectUri}</code>
        </div>
        {question.households.length === 1 ? (
          <p>Household: <bdi><strong>{question.households[0]!.name}</strong></bdi></p>
        ) : (
          <Field label="Household">
            <select value={household} onChange={(event) => setHousehold(Number(event.currentTarget.value))}>
              {question.households.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </Field>
        )}
        <Field label="Name">
          <input maxLength={50} autocomplete="off" value={name} onInput={(event) => setName(event.currentTarget.value)} />
        </Field>
        <Choice
          label="Access"
          value={access}
          options={[['look', accessNames.look], ['change', accessNames.change]]}
          onChange={setAccess}
        />
        <small>
          {access === 'look' ? 'Can read inventory, orders, pick lists and print jobs.' : 'Can also change inventory, add photos and print labels.'}
          {' '}Revoke in Account at any time.
        </small>
        <Problem text={error} reveal />
        <div class="buttons">
          <button type="button" disabled={busy} onClick={() => answer(null)}>Cancel</button>
          <button type="button" class="primary" disabled={busy || !name.trim()} onClick={() => answer({ name: name.trim(), access })}>Allow</button>
        </div>
      </div>
    </main>
  );
}

export function AssistantsSection() {
  const { data, error, reload } = useLive(api.assistants, []);
  const { busy, error: problem, run } = useAction();
  return (
    <Section title="Connected assistants">
      <div class="assistant-setup">
        <small>In your assistant, connect to this MCP server and sign in:</small>
        <code>{location.origin}/mcp</code>
        <small>Connections expire after 90 days without use.</small>
      </div>
      <Problem text={problem} reveal />
      <Problem text={error} />
      {error && <button type="button" onClick={reload}>Refresh connections</button>}
      <ul class="logins">
        {data?.map(({ id, name, access, createdAt, lastUsedAt, expiresAt, revokedAt }) => {
          const expired = expiresAt <= Date.now();
          const status = revokedAt !== null ? `Revoked ${date.format(revokedAt)}` : `${expired ? 'Expired' : 'Expires'} ${date.format(expiresAt)}`;
          return (
            <li key={id}>
              <div>
                <b><bdi>{name}</bdi></b> · {accessNames[access]}
                <small>Created {date.format(createdAt)} · {lastUsedAt === null ? 'Never used' : `Last used ${ago(lastUsedAt)}`}</small>
                <small>{status}</small>
              </div>
              {revokedAt === null && !expired && (
                <button type="button" disabled={busy} aria-label={`Revoke ${name}`} onClick={() => run(async () => {
                  await api.revokeAssistant(id);
                  await reload();
                })}>
                  Revoke
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
