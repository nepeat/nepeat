import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { AssistantInput, AssistantQuestion } from '../../shared/assistants.js';
import { api } from '../api.js';
import { ago } from '../format.js';
import { useAction } from '../hooks.js';
import { queries, useOnce, useServer } from '../server.js';
import { Choice, Field, PendingPage, Problem, Section, useTitle } from '../ui.js';
import { useKeptPlace } from '../wide/kept-place.js';

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const address = 'my-1 block text-[0.95rem] wrap-anywhere select-all';
const accessNames = { look: 'Read only', change: 'Read/Write' };

export function ConnectPage() {
  useTitle('Connect an assistant');
  useKeptPlace();
  const ticket = location.hash.slice(1);
  const { data, error } = useOnce([ticket], () => api.assistantQuestion(ticket));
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
    <main class="grid min-h-dvh max-w-[31rem] items-center pb-[max(1rem,var(--inset-bottom),var(--keyboard,0px)+1rem)] desk:mx-auto">
      <div class="consent-card min-w-0 rounded-md bg-surface p-[clamp(1rem,4vw,1.5rem)] wrap-anywhere [&_small]:block">
        <small><b>binventory</b> · Signed in as <bdi>{question.person}</bdi></small>
        <h1><bdi>{question.name}</bdi> wants to use your inventory</h1>
        <p>This name was supplied by the assistant, not verified by binventory.</p>
        <div class="mt-4">
          <small>After you allow, access goes to <strong><bdi>{new URL(question.redirectUri).host}</bdi></strong>.</small>
          <code dir="ltr" class={address}>{question.redirectUri}</code>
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
        <div class="mb-2 *:min-w-0 [&_label]:flex-auto [&_label>span]:justify-center">
          <Choice
            label="Access"
            value={access}
            options={[['look', accessNames.look], ['change', accessNames.change]]}
            onChange={setAccess}
          />
        </div>
        <small>
          {access === 'look' ? 'Can read inventory, orders, pick lists and print jobs.' : 'Can also change inventory, add photos and print labels.'}
          {' '}Revoke in Account at any time.
        </small>
        <Problem text={error} reveal />
        <div class="buttons *:flex-auto">
          <button type="button" disabled={busy} onClick={() => answer(null)}>Cancel</button>
          <button type="button" class="primary" disabled={busy || !name.trim()} onClick={() => answer({ name: name.trim(), access })}>Allow</button>
        </div>
      </div>
    </main>
  );
}

/** A line of an account: who or what gets in, and the button that ends it. */
export const Login = ({ action, children }: { action?: ComponentChildren; children: ComponentChildren }) => (
  <li class="flex items-center justify-between gap-4 border-b border-line py-3">
    <div class="min-w-0 wrap-anywhere [&>small]:block">{children}</div>
    {action}
  </li>
);

export function AssistantsSection() {
  const { data, error, reload } = useServer(queries.assistants);
  const { busy, error: problem, run } = useAction();
  return (
    <Section title="Connected assistants">
      <div class="[&>small]:block">
        <small>In your assistant, connect to this MCP server and sign in:</small>
        <code class={address}>{location.origin}/mcp</code>
        <small>Connections expire after 90 days without use.</small>
      </div>
      <Problem text={problem} reveal />
      <Problem text={error} />
      {error && <button type="button" onClick={reload}>Refresh connections</button>}
      <ul>
        {data?.map(({ id, name, access, createdAt, lastUsedAt, expiresAt, revokedAt }) => {
          const expired = expiresAt <= Date.now();
          const status = revokedAt !== null ? `Revoked ${date.format(revokedAt)}` : `${expired ? 'Expired' : 'Expires'} ${date.format(expiresAt)}`;
          return (
            <Login key={id} action={revokedAt === null && !expired && (
              <button type="button" disabled={busy} aria-label={`Revoke ${name}`} onClick={() => run(async () => {
                await api.revokeAssistant(id);
                await reload();
              })}>
                Revoke
              </button>
            )}>
              <b><bdi>{name}</bdi></b> · {accessNames[access]}
              <small>Created {date.format(createdAt)} · {lastUsedAt === null ? 'Never used' : `Last used ${ago(lastUsedAt)}`}</small>
              <small>{status}</small>
            </Login>
          );
        })}
      </ul>
    </Section>
  );
}
