import { useState } from 'preact/hooks';
import type { Household, NewInvite } from '../../shared/types.js';
import { accountId, householdId, multipleHomes } from '../account-storage.js';
import { api, leaveAfter } from '../api.js';
import { ask, Dialog } from '../dialog.js';
import { RELOADING, useAction, useLive } from '../hooks.js';
import { Icon } from '../icons.js';
import { Field, PendingPage, Problem, Section, useTitle } from '../ui.js';
import './household.css';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function ShareInvite({ invite }: { invite: NewInvite }) {
  const [feedback, say] = useState('');
  const copy = async (what: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      say(`${what} copied.`);
    } catch {
      say(`Select the ${what.toLowerCase()} above to copy it manually.`);
    }
  };
  const share = async () => {
    try {
      await navigator.share({ title: 'Household inventory', url: invite.link });
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) say('Could not share. Copy the link instead.');
    }
  };
  return (
    <div class="invite-card">
      <div class="invite-line">
        <strong>{invite.code.match(/.../g)!.join(' ')}</strong>
        <button type="button" onClick={() => copy('Code', invite.code)}>Copy code</button>
      </div>
      <div class="invite-line">
        <span>{invite.link}</span>
        <button type="button" onClick={() => copy('Link', invite.link)}>Copy link</button>
      </div>
      {typeof navigator.share === 'function' && <button type="button" class="wide primary" onClick={share}>Share link</button>}
      <small role="status">{feedback || 'Copy or share now. The code won’t be shown again after you leave.'}</small>
    </div>
  );
}

export function HouseholdList() {
  if (!multipleHomes) return null;
  return <SwitchHomes />;
}

function SwitchHomes() {
  const { data } = useLive(api.session, []);
  if (!data?.households || data.households.length < 2) return null;
  return (
    <div class="household-list" role="group" aria-label="Households">
      <small>Households</small>
      {data.households.map(({ id, name }) => {
        const here = String(id) === householdId;
        return (
          <a key={id} href={here ? '/account/household' : `/?household=${id}`} aria-current={here ? 'true' : undefined}
            target={here ? undefined : '_self'} onClick={() => !here && dispatchEvent(new Event(RELOADING))}>
            <Icon name={here ? 'check' : 'home'} />
            <bdi>{name}</bdi>
          </a>
        );
      })}
    </div>
  );
}

function Invites({ data, shortcut = false }: { data: Household; shortcut?: boolean }) {
  const { busy, error, run } = useAction();
  const [created, setCreated] = useState<NewInvite[]>([]);
  const cancel = async (id: number) => {
    if (await ask({ question: `Cancel invite #${id}?`, note: 'The link and code will stop working.', yes: 'Cancel invite' })) {
      void run(() => api.cancelInvite(id));
    }
  };
  const make = () => run(async () => {
    const invite = await api.invite();
    setCreated((before) => [...before, invite]);
  });
  return (
    <Section title={shortcut ? 'Household' : 'Invites'} action={
      <button type="button" class="primary" disabled={busy} onClick={make}>Create invite</button>
    }>
      {shortcut && <HouseholdLink data={data} />}
      <small>One person, valid for 7 days. They can see and edit everything{householdId === '1' && ', including factory logins'}.</small>
      <Problem text={error} reveal />
      {!!data.invites.length && (
        <ul class="logins">
          {data.invites.map(({ id, expiresAt }) => (
            <li key={id} class="open-invite">
              <div>
                <div class="invite-line">
                  <div><b>Invite #{id}</b><small>Expires {when.format(expiresAt)}</small></div>
                  <button type="button" disabled={busy} onClick={() => cancel(id)}>Cancel</button>
                </div>
                {created.map((invite) => invite.id === id && <ShareInvite key={id} invite={invite} />)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function HouseholdLink({ data }: { data: Household }) {
  return (
    <a class="household-link" href="/account/household">
      <Icon name="home" />
      <span><bdi>{data.name}</bdi><small>People and settings</small></span>
      <Icon name="chevron" />
    </a>
  );
}

export function HouseholdSection() {
  const { data, error } = useLive(api.household, []);
  if (!data) return <Problem text={error} />;
  if (data.role === 'member') return <HouseholdLink data={data} />;
  return <Invites data={data} shortcut />;
}

function HouseholdForm({ data, closing, onClose }: { data: Household; closing: boolean; onClose: () => void }) {
  const [name, setName] = useState(closing ? '' : data.name);
  const [country, setCountry] = useState(data.country);
  const { busy, error, run } = useAction();
  const save = () => run(async () => {
    if (closing) return leaveAfter(() => api.changeHousehold({ action: 'close', name }));
    await api.changeHousehold({ action: 'rename', name, country });
    onClose();
  });
  return (
    <Dialog title={closing ? 'Close household?' : 'Edit household'} onClose={onClose}>
      {(close) => (
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          {closing && <p>Everyone will lose access immediately. The site operator can reopen it for 14 days.</p>}
          <Field label={closing ? `Type “${data.name}” to confirm` : 'Household name'}>
            <input value={name} maxLength={80} autocomplete="off" onInput={(event) => setName(event.currentTarget.value)} />
          </Field>
          {!closing && <Field label="Country">
            <input value={country} maxLength={80} onInput={(event) => setCountry(event.currentTarget.value)} />
          </Field>}
          <Problem text={error} reveal />
          <div class="buttons sticky">
            <button type="button" onClick={close} disabled={busy}>Cancel</button>
            <button class={closing ? 'danger' : 'primary'} disabled={busy || (closing ? name !== data.name : !name.trim() || !country.trim())}>
              {closing ? 'Close household' : 'Save'}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

type Person = Household['people'][number];

function ManagePerson({ person, home, onClose }: { person: Person; home: string; onClose: () => void }) {
  const { busy, error, run } = useAction();
  const { id, name, admin } = person;
  const manage = async (action: 'remove' | 'handover' | 'promote') => {
    const choice = {
      remove: {
        question: `Remove ${name} from ${home}?`, note: 'Their changes will stay in History. Their other households won’t change.', yes: 'Remove',
      },
      promote: {
        question: `Make ${name} an owner?`, note: 'You’ll both be able to invite and remove people, manage printers and close the household.', yes: 'Make owner',
      },
      handover: {
        question: `Hand over ${home} to ${name}?`, note: 'You’ll become a member. Your unused invites will be canceled.', yes: 'Hand over',
      },
    }[action];
    if (!await ask(choice)) return;
    void run(async () => {
      if (action === 'remove') await api.removePerson(id);
      else await api.changeHousehold({ action, person: id });
      onClose();
    });
  };
  return (
    <Dialog title={name} onClose={onClose} focusNothing>
      {(close) => (
        <>
          <Problem text={error} reveal />
          {!admin && <button type="button" class="wide" disabled={busy} onClick={() => manage('promote')}>Make owner</button>}
          <button type="button" class="wide" disabled={busy} onClick={() => manage('handover')}>Hand over ownership</button>
          <button type="button" class="wide household-danger" disabled={busy} onClick={() => manage('remove')}>Remove from household</button>
          <button type="button" class="wide link" onClick={close}>Cancel</button>
        </>
      )}
    </Dialog>
  );
}

export function HouseholdPage() {
  const { data, error } = useLive(api.household, []);
  useTitle(data?.name ?? 'Household');
  const [form, setForm] = useState<'edit' | 'close'>();
  const [chosen, setChosen] = useState<number>();
  const { busy, error: problem, run } = useAction();
  if (!data) return <PendingPage error={error} />;
  const owner = data.role === 'owner';
  const canLeave = !owner || data.people.some(({ id, admin }) => admin && String(id) !== accountId);
  const person = data.people.find(({ id }) => id === chosen);
  const leave = async () => {
    if (await ask({
      question: `Leave ${data.name}?`, note: 'You’ll need a new invite to come back. Your changes will stay in History.', yes: 'Leave',
    })) void run(() => leaveAfter(() => api.changeHousehold({ action: 'leave' })));
  };
  return (
    <main class="household">
      <small><a href="/account">Account</a> / Household</small>
      <div class="section-head">
        <h1><bdi>{data.name}</bdi></h1>
        {owner && <button type="button" onClick={() => setForm('edit')}>Edit</button>}
      </div>
      <Problem text={error || problem} reveal />
      <Section title="People">
        <ul class="people">
          {data.people.map(({ id, name, admin, emails }) => {
            const me = String(id) === accountId;
            return (
              <li key={id}>
                <div>
                  <b><bdi>{name}</bdi></b>{me && ' (you)'}
                  <small>{admin ? 'Owner' : 'Member'}{emails.length > 0 && ` · ${emails.join(', ')}`}</small>
                </div>
                {owner && !me && <button type="button" aria-label={`Manage ${name}`} onClick={() => setChosen(id)}>Manage</button>}
              </li>
            );
          })}
        </ul>
      </Section>
      {owner && <Invites data={data} />}
      <div class="household-end">
        {!canLeave && data.people.length > 1 && <small>To leave, hand over ownership first.</small>}
        {canLeave && <button class="link household-danger" type="button" disabled={busy} onClick={leave}>Leave household</button>}
        {owner && <button class="link household-danger" type="button" onClick={() => setForm('close')}>Close household</button>}
      </div>
      {owner && form && <HouseholdForm data={data} closing={form === 'close'} onClose={() => setForm(undefined)} />}
      {owner && person && <ManagePerson person={person} home={data.name} onClose={() => setChosen(undefined)} />}
    </main>
  );
}
