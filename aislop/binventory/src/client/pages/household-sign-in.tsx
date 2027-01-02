import { useState } from 'preact/hooks';
import type { HouseholdSignIn } from '../../shared/household-sign-in.js';
import { api } from '../api.js';
import { ask, Dialog } from '../dialog.js';
import { useAction } from '../hooks.js';
import { queries, useOwn } from '../server.js';
import { Field, Problem, Section } from '../ui.js';

const line = 'flex items-center justify-between gap-2';

function Address({ label, address }: { label: string; address: string }) {
  const [feedback, say] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      say('Copied.');
    } catch {
      say('Select it above to copy it.');
    }
  };
  return (
    <div>
      <small>{label}</small>
      <div class={line}>
        <span class="min-w-0 text-sm wrap-anywhere select-all">{address}</span>
        <button type="button" class="flex-none px-3" aria-label={`Copy ${label.toLowerCase()}`} onClick={copy}>Copy</button>
      </div>
      <small role="status" class="empty:hidden">{feedback}</small>
    </div>
  );
}

const states = { on: 'On', tested: 'Off, tested', untested: 'Off, not tested' };

/** What stops working. */
function losses({ onlyWay, assistants }: HouseholdSignIn) {
  const people = onlyWay && `${onlyWay} ${onlyWay === 1 ? 'person has' : 'people have'} no other login.`;
  const connected = assistants.length > 0 && `This also disconnects ${new Intl.ListFormat('en').format(assistants)}.`;
  return ['Everyone who came in this way is signed out.', people, connected].filter(Boolean).join(' ');
}

function SignInForm({ data, save, onClose }: {
  data: HouseholdSignIn;
  save: (work: () => Promise<{ location: string } | undefined>) => Promise<void>;
  onClose: () => void;
}) {
  const { provider } = data;
  const [name, setName] = useState(provider?.name ?? '');
  const [issuer, setIssuer] = useState(provider?.issuer ?? '');
  const [clientId, setClientId] = useState(provider?.clientId ?? '');
  const [secret, setSecret] = useState('');
  const [isOpen, setOpen] = useState(provider?.isOpen ?? true);
  const [group, setGroup] = useState(provider?.group ?? '');
  const [writers, setWriters] = useState(provider?.writers ?? '');
  const { busy, error, run } = useAction();
  const keepsSecret = provider?.issuer === issuer.trim() && provider.clientId === clientId.trim();
  const submit = () => run(async () => {
    if (provider?.state === 'on' && (!keepsSecret || secret) && !await ask({ question: `Turn ${provider.name} off and save?`, note: losses(data), yes: 'Turn off and save' })) return;
    await save(() => api.setOwnSignIn({ name, issuer, clientId, isOpen, group, writers, ...(secret.trim() && { secret }) }));
    onClose();
  });
  return (
    <Dialog title={provider ? 'Edit sign-in' : 'Set up sign-in'} onClose={onClose}>
      {(close) => (
        <form class="grid gap-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          <Address label="Redirect address" address={data.callback} />
          <Field label="Name">
            <input value={name} maxLength={40} autocomplete="off" onInput={(event) => setName(event.currentTarget.value)} />
          </Field>
          <Field label="Issuer">
            <input type="url" value={issuer} maxLength={300} autocomplete="off" placeholder="https://" onInput={(event) => setIssuer(event.currentTarget.value)} />
          </Field>
          <Field label="Client ID">
            <input value={clientId} maxLength={300} autocomplete="off" autocapitalize="off" spellcheck={false} onInput={(event) => setClientId(event.currentTarget.value)} />
          </Field>
          <Field label="Client secret">
            <input type="password" value={secret} maxLength={500} autocomplete="new-password" placeholder={keepsSecret ? 'Saved' : ''} onInput={(event) => setSecret(event.currentTarget.value)} />
          </Field>
          <label class="flex min-h-touch items-center gap-3">
            <input type="checkbox" class="m-0 size-5 min-h-0 flex-none" checked={isOpen} onChange={(event) => setOpen(event.currentTarget.checked)} />
            <span>Everybody it lets in joins this space</span>
          </label>
          <Field label="Group needed (optional)">
            <input value={group} maxLength={200} autocomplete="off" autocapitalize="off" spellcheck={false} onInput={(event) => setGroup(event.currentTarget.value)} />
          </Field>
          {isOpen && <Field label="Group that joins as writers (optional)">
            <input value={writers} maxLength={200} autocomplete="off" autocapitalize="off" spellcheck={false} onInput={(event) => setWriters(event.currentTarget.value)} />
          </Field>}
          <Problem text={error} reveal />
          <div class="buttons sticky">
            <button type="button" onClick={close} disabled={busy}>Cancel</button>
            <button class="primary" disabled={busy || !name.trim() || !issuer.trim() || !clientId.trim() || (!secret.trim() && !keepsSecret)}>Save</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** Only for owners, in a household whose sign-in the site's admin has opened. */
export function OwnSignIn() {
  const { data, error, reload } = useOwn(queries.ownSignIn);
  const { busy, error: problem, run } = useAction();
  const [editing, setEditing] = useState(false);
  if (!data) return <Problem text={error} />;
  const { provider, confirm } = data;
  const change = async (work: () => Promise<{ location: string } | undefined>) => {
    const first = await work();
    if (first) return location.assign(first.location);
    await reload();
  };
  const edit = () => (confirm ? location.assign(confirm) : setEditing(true));
  const test = () => run(async () => location.assign((await api.testOwnSignIn()).location));
  const turnOff = async () => {
    if (await ask({ question: `Turn ${provider!.name} off?`, note: losses(data), yes: 'Turn off' })) void run(() => change(() => api.turnOwnSignIn('off')));
  };
  const remove = async () => {
    if (await ask({ question: `Remove ${provider!.name}?`, note: losses(data), yes: 'Remove' })) void run(() => change(api.removeOwnSignIn));
  };
  return (
    <Section title="Sign-in" action={<button type="button" disabled={busy} onClick={edit}>{provider ? 'Edit' : 'Set up'}</button>}>
      <Problem text={error || problem} reveal />
      {provider && (
        <div class="mt-3 grid gap-3 rounded-md bg-surface p-4 [&_small]:block">
          <div class="wrap-anywhere">
            <div class={line}>
              <b class="min-w-0"><bdi>{provider.name}</bdi></b>
              <span class={`flex-none font-semibold ${provider.state === 'on' ? 'text-good' : 'text-quiet'}`}>{states[provider.state]}</span>
            </div>
            <small>{provider.issuer}</small>
            <small>{provider.isOpen ? 'Everybody it lets in joins' : 'Only invited people'}{provider.group && ` · Group ${provider.group}`}</small>
          </div>
          {provider.state === 'on' && <Address label="Sign-in page" address={data.page} />}
          <div class="flex flex-wrap items-center justify-end gap-2">
            <button type="button" class="link mr-auto text-bad" disabled={busy} onClick={remove}>Remove</button>
            {provider.state === 'on' ? <button type="button" disabled={busy} onClick={turnOff}>Turn off</button>
              : <button type="button" class={provider.state === 'untested' ? 'primary' : ''} disabled={busy} onClick={test}>Test</button>}
            {provider.state === 'tested' && <button type="button" class="primary" disabled={busy} onClick={() => run(() => change(() => api.turnOwnSignIn('on')))}>Turn on</button>}
          </div>
        </div>
      )}
      {editing && <SignInForm data={data} save={change} onClose={() => setEditing(false)} />}
    </Section>
  );
}

/** Whom an owner has removed from a household that people join by signing in. */
export function RemovedPeople() {
  const { data, error, reload } = useOwn(queries.removedPeople);
  const { busy, error: problem, run } = useAction();
  if (!data?.length) return <Problem text={error} />;
  return (
    <Section title="Removed">
      <Problem text={problem} reveal />
      <ul class="mt-3 divide-y divide-line rounded-md bg-surface px-4">
        {data.map((person) => (
          <li key={person.at} class="flex min-h-touch items-center justify-between gap-3 py-3">
            <bdi class="min-w-0 wrap-anywhere">{person.name}</bdi>
            <button type="button" class="flex-none" aria-label={`Let ${person.name} in again`} disabled={busy}
              onClick={() => run(async () => { await api.letInAgain(person); await reload(); })}>Let in again</button>
          </li>
        ))}
      </ul>
    </Section>
  );
}
