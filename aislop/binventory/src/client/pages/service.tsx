import { useState } from 'preact/hooks';
import type { HouseholdAction, ManagedHousehold } from '../../shared/operator.js';
import type { NewInvite } from '../../shared/types.js';
import { api } from '../api.js';
import { ask } from '../dialog.js';
import { ago } from '../format.js';
import { useAction, useLive } from '../hooks.js';
import { PendingPage, Problem, Section, useTitle } from '../ui.js';
import { ShareInvite } from './household.js';
import './service.css';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const cost = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const size = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB`
  : bytes > 0 && bytes < 1e6 ? '<1 MB' : `${Math.round(bytes / 1e6)} MB`;

function InvalidEntries() {
  const [pages, setPages] = useState(['']);
  const before = pages.at(-1)!;
  const { data, error, reload } = useLive(() => api.invalidCodes(before), [before]);
  return (
    <div>
      <Problem text={error} />
      <div class="buttons">
        <button type="button" onClick={() => pages.length > 1 ? setPages(['']) : reload()}>Refresh</button>
        {pages.length > 1 && <button type="button" onClick={() => setPages(pages.slice(0, -1))}>Newer</button>}
        {data?.next && <button type="button" onClick={() => setPages([...pages, data.next!])}>Older</button>}
      </div>
      {data && !data.codes.length && <p>No mistyped codes yet.</p>}
      <ul class="logins">
        {data?.codes.map((entry) => (
          <li key={entry.id}>
            <div><b>{entry.code}</b><small>Last tried {when.format(entry.lastAt)}</small></div>
            <div class="attempts">{entry.attempts} {entry.attempts === 1 ? 'try' : 'tries'}<small>{entry.overLimit} over limit</small></div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Household({ home, busy, change }: {
  home: ManagedHousehold;
  busy: boolean;
  change: (action: HouseholdAction) => void;
}) {
  const { state, restoreUntil } = home;
  const canRestore = restoreUntil !== null && restoreUntil > Date.now();
  return (
    <li class="managed-home">
      <div class="service-line">
        <h3>{home.name}</h3>
        <span class={state}>{state === 'open' ? 'Active' : state === 'paused' ? 'Paused' : 'Closed'}</span>
      </div>
      <small>{home.owners.join(', ')} · {home.people} {home.people === 1 ? 'person' : 'people'}</small>
      <dl>
        <div><dt>Things</dt><dd>{home.things.toLocaleString()}</dd></div>
        <div><dt>Storage</dt><dd>{size(home.bytes)}</dd></div>
        <div><dt>Claude this month</dt><dd>{home.readings} · {cost.format(home.dollars)}</dd></div>
      </dl>
      <div class="service-line">
        <small>{restoreUntil !== null
          ? canRestore ? `Restore by ${when.format(restoreUntil)}` : 'The 14 days are up.'
          : home.last ? `Last used ${ago(home.last)}` : 'Not used yet'}</small>
        {state !== 'closed' && <button type="button" class="link" disabled={busy} onClick={() => change('close')}>Close</button>}
        {state === 'open' && <button type="button" disabled={busy} onClick={() => change('pause')}>Pause</button>}
        {state === 'paused' && <button type="button" disabled={busy} onClick={() => change('resume')}>Resume</button>}
        {canRestore && <button type="button" disabled={busy} onClick={() => change('restore')}>Restore</button>}
      </div>
    </li>
  );
}

export function ServicePage() {
  useTitle('Admin land');
  const { data, error, reload } = useLive(api.service, []);
  const { busy, run, error: problem } = useAction();
  const [created, setCreated] = useState<NewInvite[]>([]);
  const [showCodes, setShowCodes] = useState(false);
  if (!data) return <PendingPage error={error} />;
  const make = () => run(async () => {
    const invite = await api.startInvite();
    setCreated((before) => [...before, invite]);
  });
  const cancel = async (id: number) => {
    if (await ask({ question: `Cancel invite #${id}?`, note: 'The link and code will stop working.', yes: 'Cancel invite' })) {
      void run(() => api.cancelStart(id));
    }
  };
  const change = async ({ id, name }: ManagedHousehold, action: HouseholdAction) => {
    const closing = action === 'close';
    if ((closing || action === 'pause') && !await ask({
      question: `${closing ? 'Close' : 'Pause'} ${name}?`,
      note: closing ? 'Everyone loses access and open invites are canceled. You can restore the household for 14 days.'
        : 'Nobody can get in until you resume. Everything stays in place.',
      yes: closing ? 'Close household' : 'Pause household',
    })) return;
    void run(() => api.manageHome(id, action));
  };
  return (
    <main class="service">
      <div class="service-line"><a href="/account">Account</a><button type="button" class="link" onClick={reload}>Refresh</button></div>
      <h1>Admin land</h1>
      <Problem text={error || problem} reveal />
      <div class="service-grid">
        <Section title="Households">
          <ul class="managed-homes">
            {data.households.map((home) =>
              <Household key={home.id} home={home} busy={busy} change={(action) => change(home, action)} />)}
          </ul>
        </Section>
        <div>
          <Section title="New households" action={data.enabled &&
            <button type="button" class="primary" disabled={busy} onClick={make}>Create invite</button>}>
            <small>{data.enabled ? 'One person can start a household. The invite lasts 7 days.' : 'Invites for new households are off.'}</small>
            {!!data.invites.length && <ul class="logins">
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
            </ul>}
          </Section>
          <Section title="People">
            <small>Premium applies to every household a person owns.</small>
            <ul class="logins">
              {data.people.map(({ id, name, premium }) => (
                <li key={id}>
                  <b>{name}</b>
                  <button type="button" role="switch" aria-checked={premium} aria-label={`Premium for ${name}`}
                    disabled={busy} onClick={() => run(() => api.setPremium(id, !premium))}>
                    {premium ? 'Premium on' : 'Premium off'}
                  </button>
                </li>
              ))}
            </ul>
          </Section>
          <button type="button" class="wide" aria-expanded={showCodes} onClick={() => setShowCodes(!showCodes)}>
            {showCodes ? 'Hide mistyped codes' : 'Mistyped invite codes'}
          </button>
          {showCodes && <InvalidEntries />}
        </div>
      </div>
    </main>
  );
}
