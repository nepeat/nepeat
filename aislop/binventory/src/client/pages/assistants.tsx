import { useEffect, useRef, useState } from 'preact/hooks';
import type { AssistantInput } from '../../shared/assistants.js';
import { api, Conflict } from '../api.js';
import { ago } from '../format.js';
import { useAction, useLive } from '../hooks.js';
import { Choice, Field, Problem, Section } from '../ui.js';
import './assistants.css';

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const accessNames = { look: 'Look only', change: 'Look and change' };

function TokenCard({ name, token, hide }: { name: string; token: string; hide: () => void }) {
  const [feedback, say] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current?.focus(), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(token);
      say('Token copied.');
    } catch {
      say('Select the token above to copy it manually.');
    }
  };
  return (
    <div class="assistant-token">
      <b>Copy the token for {name} now. It won’t be shown again.</b>
      <code>{token}</code>
      <div class="buttons">
        <button ref={button} type="button" class="primary" onClick={copy}>Copy token</button>
        <button type="button" onClick={hide}>Hide token</button>
      </div>
      <small role="status">{feedback}</small>
    </div>
  );
}

export function AssistantsSection() {
  const { data, error, reload } = useLive(api.assistants, []);
  const { busy, error: problem, run } = useAction();
  const [name, setName] = useState('');
  const [access, setAccess] = useState<AssistantInput['access']>('look');
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [token, setToken] = useState<{ name: string; token: string }>();
  const hide = () => setToken(undefined);
  useEffect(() => {
    addEventListener('pagehide', hide);
    return () => removeEventListener('pagehide', hide);
  }, []);

  const create = () => run(async () => {
    try {
      const result = await api.createAssistant({ name: name.trim(), access }, key);
      setToken({ name: name.trim(), token: result.token });
      setName('');
      setAccess('look');
      setKey(crypto.randomUUID());
    } catch (failure) {
      if (!(failure instanceof Conflict)) throw failure;
      setKey(crypto.randomUUID());
      await reload();
      throw new Error('The token was created, but its value was lost. Revoke it below and create a new one.', { cause: failure });
    }
  });

  return (
    <Section title="Connect an assistant">
      <small>Give an assistant access to your inventory over MCP. Personal tokens expire after 90 days.</small>
      {token ? <TokenCard {...token} hide={hide} /> : (
        <form
          class="assistant-form"
          inert={busy}
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <Field label="Token name">
            <input
              required
              maxLength={50}
              placeholder="e.g. Capy"
              autocomplete="off"
              value={name}
              onInput={(event) => setName(event.currentTarget.value)}
            />
          </Field>
          <Choice
            label="Access"
            value={access}
            options={[['look', accessNames.look], ['change', accessNames.change]]}
            onChange={setAccess}
          />
          <button type="submit" class="primary" disabled={busy || !name.trim()}>Create token</button>
        </form>
      )}
      <details class="optional-details assistant-setup" open={!!token}>
        <summary>Set up Capy</summary>
        <p>In Settings → MCP &amp; plugins, add an MCP server for <b>Only you</b>. Choose <b>Streamable HTTP</b> and enter:</p>
        <code>{location.origin}/mcp</code>
        <p>Choose <b>API key</b>. Under <b>Headers</b>, add this header, replacing the dots with your token:</p>
        <code>Authorization: Bearer …</code>
      </details>
      <Problem text={problem} reveal />
      <Problem text={error} />
      {error && <button type="button" onClick={reload}>Refresh tokens</button>}
      <ul class="logins">
        {data?.map(({ id, name, access, createdAt, lastUsedAt, expiresAt, revokedAt }) => {
          const expired = expiresAt <= Date.now();
          const status = revokedAt !== null ? `Revoked ${date.format(revokedAt)}` : `${expired ? 'Expired' : 'Expires'} ${date.format(expiresAt)}`;
          return (
            <li key={id}>
              <div>
                <b>{name}</b> · {accessNames[access]}
                <small>Created {date.format(createdAt)} · {lastUsedAt === null ? 'Never used' : `Last used ${ago(lastUsedAt)}`}</small>
                <small>{status}</small>
              </div>
              {revokedAt === null && !expired && (
                <button type="button" disabled={busy} aria-label={`Revoke ${name}`} onClick={() => run(async () => {
                  await api.revokeAssistant(id);
                  if (token?.name === name) hide();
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
