import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { GivenRole, Membership } from '../../shared/households.js';
import type { Household, HouseholdInvite, NewInvite } from '../../shared/types.js';
import { accountId, householdId, setMultipleHomes } from '../account-storage.js';
import { api, leaveAfter } from '../api.js';
import { ask, Dialog } from '../dialog.js';
import { openHousehold } from '../app-controls.js';
import { useAction } from '../hooks.js';
import { queries, useOwn, useServer } from '../server.js';
import { Icon } from '../icons.js';
import { isPlainClick } from '../router.js';
import { followRole, ForWriters } from '../rights.js';
import { Choice, Field, Notice, PendingPage, Problem, Section, useTitle } from '../ui.js';
import { useWide } from '../wide/use-wide.js';
import { OwnSignIn, RemovedPeople } from './household-sign-in.js';
import './household.css';

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

const when = (at: number) => <time dateTime={new Date(at).toISOString()}>{day.format(at)}, <span class="whitespace-nowrap">{time.format(at)}</span></time>;

const card = 'rounded-md bg-surface px-4';
const line = 'flex items-center justify-between gap-2';
const digits = 'tracking-[0.06em] tabular-nums';

const ROLES = { member: 'Member', writer: 'Writer' } as const;
const CAN: Record<GivenRole, string> = {
  member: 'Can look, move, count and lend.',
  writer: 'Can see and change everything, including factory logins.',
};

const grouped = (code: string) => code.match(/.../g)!.join(' ');

function ShareInvite({ invite }: { invite: NewInvite }) {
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
      await navigator.share({ title: 'Inventory invite', url: invite.link });
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) say('Could not share. Copy the link instead.');
    }
  };
  return (
    <div class="invite-card mt-3 grid gap-3">
      <div class={line}>
        <strong class={`${digits} text-[clamp(1.1rem,5vw,1.4rem)] select-all`}>{grouped(invite.code)}</strong>
        <button type="button" class="flex-none px-3" onClick={() => copy('Code', invite.code)}>Copy code</button>
      </div>
      <div class={line}>
        <span class="min-w-0 text-sm wrap-anywhere select-all">{invite.link}</span>
        <button type="button" class="flex-none px-3" onClick={() => copy('Link', invite.link)}>Copy link</button>
      </div>
      {typeof navigator.share === 'function' && <button type="button" class="primary" onClick={share}>Share link</button>}
      <small role="status" class="empty:hidden">{feedback}</small>
    </div>
  );
}

const Homes = createContext<Membership[]>([]);

export function Households({ children }: { children: ComponentChildren }) {
  const wide = useWide();
  const [initial] = useState(() => JSON.parse(decodeURIComponent(document.documentElement.dataset['multiple'] || '[]')) as Membership[]);
  const { data } = useServer({ ...queries.session, enabled: !!householdId });
  const homes = data?.households ?? initial;
  useLayoutEffect(() => setMultipleHomes(homes.length > 1), [homes]);
  const role = data?.households?.find(({ id }) => String(id) === householdId)?.role;
  useLayoutEffect(() => { if (role) followRole(role); }, [role]);
  return <Homes.Provider value={homes}>{!wide && <CurrentHousehold />}{children}</Homes.Provider>;
}

export function CurrentHousehold() {
  const homes = useContext(Homes);
  const current = homes.length > 1 && homes.find(({ id }) => String(id) === householdId);
  const label = useRef<HTMLAnchorElement>(null);
  useLayoutEffect(() => {
    const el = label.current;
    if (!el || el.parentElement?.id !== 'app') return;
    const style = document.documentElement.style;
    const measure = () => style.setProperty('--home-bar', `${el.offsetHeight}px`);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(el);
    return () => {
      observer.disconnect();
      style.removeProperty('--home-bar');
    };
  }, [!!current]);
  if (!current) return null;
  return (
    <a ref={label} class="current-home flex items-center gap-2 font-condensed text-lg leading-tight font-semibold wrap-anywhere no-underline print:hidden [.bar_&]:max-w-[15rem] [&>.icon]:size-5" href="/account/household" aria-label={`Current space: ${current.name}`}>
      <Icon name="home" /><bdi>{current.name}</bdi>
    </a>
  );
}

export function HouseholdList() {
  const homes = useContext(Homes);
  const { run, error } = useAction();
  if (homes.length < 2) return null;
  return (
    <div class="household-list mb-3 border-b border-line pb-3" role="group" aria-label="Spaces">
      <small class="block px-4 py-2 font-[family-name:system-ui,sans-serif] text-sm leading-tight font-normal">Spaces</small>
      <Problem text={error} />
      {homes.map(({ id, name }) => {
        const here = String(id) === householdId;
        const href = here ? '/account/household' : `/?household=${id}`;
        return (
          <a key={id} href={href} aria-current={here ? 'true' : undefined}
            target={here ? undefined : '_self'} onClick={(event) => {
              if (here || !isPlainClick(event)) return;
              event.preventDefault();
              event.stopPropagation();
              void run(() => openHousehold(href, name, () => api.switchHousehold(id)));
            }}>
            <Icon name={here ? 'check' : 'home'} />
            <bdi class="wrap-anywhere whitespace-normal">{name}</bdi>
          </a>
        );
      })}
    </div>
  );
}

export const RECENT_INVITES = 4;

function InviteRow({ invite, cancel }: { invite: HouseholdInvite; cancel?: () => void }) {
  const { id, createdAt, createdBy, expiresAt, usedBy, code, link, status, role } = invite;
  const open = status === 'open';
  return (
    <li class="py-4 wrap-anywhere">
      <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div class="grid flex-[1_1_13rem] gap-1">
          {!code && <b>Code not saved</b>}
          {code && !open && <strong class={digits}>{grouped(code)}</strong>}
          {open && <b>Open until {when(expiresAt)}</b>}
          <small>{role && `${ROLES[role]} · `}By <bdi>{createdBy}</bdi> · {when(createdAt)}</small>
        </div>
        {open && cancel && <button type="button" onClick={cancel}>Cancel</button>}
        {!open && <span class="text-sm text-quiet">{status === 'used' ? <>Used by <bdi>{usedBy}</bdi></> : status === 'expired' ? 'Expired' : 'Canceled'}</span>}
      </div>
      {open && code && link && <ShareInvite invite={{ id, code, link }} />}
    </li>
  );
}

export function InviteList({ rows, total, limit, setLimit, reload, revoke }: {
  rows: HouseholdInvite[];
  total: number;
  limit: number;
  setLimit: (limit: number) => void;
  reload: () => void;
  revoke?: (id: number) => Promise<void>;
}) {
  const { busy, error: problem, run } = useAction();
  useEffect(() => {
    const soonest = Math.min(...rows.filter((row) => row.status === 'open').map((row) => row.expiresAt));
    if (!Number.isFinite(soonest)) return;
    const delay = soonest - Date.now();
    const timer = setTimeout(reload, delay > 0 ? delay : 60_000);
    return () => clearTimeout(timer);
  }, [rows, reload]);
  const cancel = async (id: number) => {
    if (revoke && !busy && await ask({ question: 'Cancel this invite?', note: 'The link and code will stop working.', yes: 'Cancel invite' })) {
      void run(() => revoke(id));
    }
  };
  return (
    <>
      <Problem text={problem} reveal />
      {total === 0 && !revoke && <p>No invites yet.</p>}
      {total > 0 && (
        <ul class={`invite-history mt-3 divide-y divide-line ${card}`}>
          {rows.map((invite) => (
            <InviteRow key={invite.id} invite={invite} {...(revoke && { cancel: () => void cancel(invite.id) })} />
          ))}
        </ul>
      )}
      {total > RECENT_INVITES && (
        <div class="buttons">
          {total > limit && <button type="button" onClick={() => setLimit(limit + RECENT_INVITES)}>Show older invites</button>}
          {limit > RECENT_INVITES && <button type="button" class="link" onClick={() => setLimit(RECENT_INVITES)}>Show fewer</button>}
        </div>
      )}
    </>
  );
}

function InviteHistory({ owner, onlyOpen }: { owner: boolean; onlyOpen: boolean }) {
  const [limit, setLimit] = useState(RECENT_INVITES);
  const { data, error, reload } = useOwn(queries.invites(limit, onlyOpen), 'asked');
  return (
    <>
      <Problem text={error} reveal />
      {data && <InviteList {...data} limit={limit} setLimit={setLimit} reload={reload} {...(owner && { revoke: api.cancelInvite })} />}
    </>
  );
}

function Invites({ data, shortcut = false }: { data: Household; shortcut?: boolean }) {
  const { busy, error, run } = useAction();
  const owner = data.role === 'owner';
  const [role, setRole] = useState<GivenRole>('member');
  return (
    <Section title={shortcut ? 'Space' : 'Invites'} action={owner &&
      <button type="button" class="primary" disabled={busy} onClick={() => run(() => api.invite(role))}>Create invite</button>
    }>
      {shortcut && <HouseholdLink data={data} />}
      {owner && (
        <div class="mt-3">
          <Choice label="Invite as" value={role} options={[['member', ROLES.member], ['writer', ROLES.writer]]} onChange={setRole} />
          <small class="mt-2 block">{CAN[role]} One person, valid for 7 days.</small>
        </div>
      )}
      <Problem text={error} reveal />
      {(!shortcut || data.invites.length > 0) && <InviteHistory owner={owner} onlyOpen={shortcut} />}
    </Section>
  );
}

function HouseholdLink({ data }: { data: Household }) {
  return (
    <a class={`my-3 flex items-center gap-3 py-3 no-underline ${card}`} href="/account/household">
      <Icon name="home" />
      <span class="grid min-w-0 flex-1 font-semibold wrap-anywhere"><bdi>{data.name}</bdi><small class="font-normal">People and settings</small></span>
      <span class="flex text-quiet [&>.icon]:size-4"><Icon name="chevron" /></span>
    </a>
  );
}

export function HouseholdSection() {
  const { data, error } = useOwn(queries.household);
  if (!data) return <Problem text={error} />;
  if (data.role !== 'owner') return <HouseholdLink data={data} />;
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
    <Dialog title={closing ? 'Close this space?' : 'Edit space'} onClose={onClose}>
      {(close) => (
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          {closing && <p>Everyone will lose access immediately. The site operator can reopen it for 14 days.</p>}
          <Field label={closing ? `Type “${data.name}” to confirm` : 'Space name'}>
            <input value={name} maxLength={80} autocomplete="off" onInput={(event) => setName(event.currentTarget.value)} />
          </Field>
          {!closing && <Field label="Country">
            <input value={country} maxLength={80} onInput={(event) => setCountry(event.currentTarget.value)} />
          </Field>}
          <Problem text={error} reveal />
          <div class="buttons sticky">
            <button type="button" onClick={close} disabled={busy}>Cancel</button>
            <button class={closing ? 'danger' : 'primary'} disabled={busy || (closing ? name !== data.name : !name.trim() || !country.trim())}>
              {closing ? 'Close space' : 'Save'}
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
  const { id, name, admin, restricted } = person;
  const manage = async (action: 'remove' | 'handover' | 'promote' | GivenRole) => {
    const choice = {
      remove: {
        question: `Remove ${name} from ${home}?`, note: 'Their changes will stay in History. Their other spaces won’t change. Open invites will be canceled.', yes: 'Remove',
      },
      member: { question: `Make ${name} a member?`, note: CAN.member, yes: 'Make member' },
      writer: { question: `Make ${name} a writer?`, note: CAN.writer, yes: 'Make writer' },
      promote: {
        question: `Make ${name} an owner?`, note: 'You’ll both be able to invite and remove people, manage printers and close the space.', yes: 'Make owner',
      },
      handover: {
        question: `Hand over ${home} to ${name}?`, note: 'You’ll become a writer. Your unused invites will be canceled.', yes: 'Hand over',
      },
    }[action];
    if (!await ask(choice)) return;
    void run(async () => {
      if (action === 'remove') await api.removePerson(id);
      else if (action === 'member' || action === 'writer') await api.changeHousehold({ action: 'role', person: id, role: action });
      else await api.changeHousehold({ action, person: id });
      onClose();
    });
  };
  return (
    <Dialog title={name} onClose={onClose} focusNothing>
      {(close) => (
        <>
          <Problem text={error} reveal />
          {!admin && (
            <>
              <button type="button" class="wide" disabled={busy} onClick={() => manage(restricted ? 'writer' : 'member')}>{restricted ? 'Make writer' : 'Make member'}</button>
              <button type="button" class="wide" disabled={busy} onClick={() => manage('promote')}>Make owner</button>
            </>
          )}
          <button type="button" class="wide" disabled={busy} onClick={() => manage('handover')}>Hand over ownership</button>
          <button type="button" class="wide text-bad" disabled={busy} onClick={() => manage('remove')}>Remove from this space</button>
          <button type="button" class="wide link" onClick={close}>Cancel</button>
        </>
      )}
    </Dialog>
  );
}

const OUTCOMES: Record<string, string> = {
  tested: 'The test worked. You can turn it on now.',
  confirmed: 'You signed in again. Change the sign-in now.',
};

export function HouseholdPage({ outcome }: { outcome: string | null }) {
  const { data, error } = useOwn(queries.household);
  useTitle(data?.name ?? 'Space');
  const [form, setForm] = useState<'edit' | 'close'>();
  const [chosen, setChosen] = useState<number>();
  const { busy, error: problem, run } = useAction();
  if (!data) return <PendingPage error={error} />;
  const owner = data.role === 'owner';
  const canLeave = !owner || data.people.some(({ id, admin }) => admin && String(id) !== accountId);
  const person = data.people.find(({ id }) => id === chosen);
  const leave = async () => {
    if (await ask({
      question: `Leave ${data.name}?`, note: 'You’ll need a new invite to come back. Your changes will stay in History. Open invites will be canceled.', yes: 'Leave',
    })) void run(() => leaveAfter(() => api.changeHousehold({ action: 'leave' })));
  };
  return (
    <main>
      <small class="mb-3 block"><a href="/account">Account</a> / Space</small>
      <div class="section-head">
        <h1><bdi>{data.name}</bdi></h1>
        {owner && <button type="button" onClick={() => setForm('edit')}>Edit</button>}
      </div>
      {outcome && OUTCOMES[outcome] && <Notice tone="good">{OUTCOMES[outcome]}</Notice>}
      <Problem text={error || problem} reveal />
      <Section title="People">
        <ul class={`mt-3 divide-y divide-line ${card}`}>
          {data.people.map(({ id, name, admin, restricted, emails }) => {
            const me = String(id) === accountId;
            return (
              <li key={id} class="flex min-h-touch items-center gap-3 py-3">
                <div class="min-w-0 flex-1 wrap-anywhere">
                  <b><bdi>{name}</bdi></b>{me && ' (you)'}
                  <small class="block">{admin ? 'Owner' : restricted ? 'Member' : 'Writer'}{emails.length > 0 && ` · ${emails.join(', ')}`}</small>
                </div>
                {owner && !me && <button type="button" aria-label={`Manage ${name}`} onClick={() => setChosen(id)}>Manage</button>}
              </li>
            );
          })}
        </ul>
      </Section>
      <ForWriters><Invites data={data} /></ForWriters>
      {owner && <RemovedPeople />}
      {owner && <OwnSignIn />}
      <div class="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line py-4">
        {!canLeave && data.people.length > 1 && <small>To leave, hand over ownership first.</small>}
        {canLeave && <button class="link text-bad" type="button" disabled={busy} onClick={leave}>Leave this space</button>}
        {owner && <button class="link text-bad" type="button" onClick={() => setForm('close')}>Close this space</button>}
      </div>
      {owner && form && <HouseholdForm data={data} closing={form === 'close'} onClose={() => setForm(undefined)} />}
      {owner && person && <ManagePerson person={person} home={data.name} onClose={() => setChosen(undefined)} />}
    </main>
  );
}
