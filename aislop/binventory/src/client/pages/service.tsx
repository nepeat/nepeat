import { useState } from 'preact/hooks';
import { adminPages, type AdminLand, type HouseholdAction, type ManagedHousehold } from '../../shared/operator.js';
import type { NewInvite } from '../../shared/types.js';
import { api } from '../api.js';
import { ask } from '../dialog.js';
import { ago } from '../format.js';
import { useAction, useLive } from '../hooks.js';
import { Icon, type IconName } from '../icons.js';
import { useUrl } from '../router.js';
import { Problem, Section, useTitle } from '../ui.js';
import { useWide } from '../wide/use-wide.js';
import { ShareInvite } from './household.js';
import './service.css';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const cost = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const size = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB`
  : bytes > 0 && bytes < 1e6 ? '<1 MB' : `${Math.round(bytes / 1e6)} MB`;

const pages: [string, IconName, string][] = [
  [adminPages.dashboard, 'types', 'Dashboard'],
  [adminPages.households, 'home', 'Households'],
  [adminPages.people, 'account', 'People'],
  [adminPages.invites, 'key', 'Invite Codes'],
];

export function ServicePage() {
  const { pathname } = useUrl();
  const wide = useWide();
  const title = pages.find(([href]) => href === pathname)![2];
  useTitle(`${title} · Admin land`);
  const nav = (
    <nav aria-label="Admin land">
      {pages.map(([href, icon, label]) => (
        <a key={href} href={href} aria-current={pathname === href ? 'page' : undefined}>
          <Icon name={icon} />{label}
        </a>
      ))}
      <a href="/" target="_self"><Icon name="back" />Inventory</a>
    </nav>
  );
  return (
    <div class={wide ? 'desk service-desk' : 'service-phone'}>
      {wide && <aside class="side"><strong class="wordmark">Admin land</strong>{nav}</aside>}
      <main class="service" key={pathname}>
        <div class="service-line">
          <div>{!wide && <strong class="service-label">Admin land</strong>}<h1>{title}</h1></div>
          <button type="button" onClick={() => location.reload()}><Icon name="update" />Refresh</button>
        </div>
        {pathname === adminPages.invites ? <InviteCodes />
          : pathname === adminPages.people ? <People />
          : <Overview dashboard={pathname === adminPages.dashboard} />}
      </main>
      {!wide && nav}
    </div>
  );
}

function Dashboard({ data }: { data: AdminLand }) {
  const { households, sharedDollars, sharedLimit, readingLimit, recentMistypes } = data;
  const count = (state: ManagedHousehold['state']) => households.filter((home) => home.state === state).length;
  const total = (field: 'things' | 'bytes' | 'readings' | 'dollars') => households.reduce((sum, home) => sum + home[field], 0);
  const warnings: string[] = [];
  if (sharedDollars >= sharedLimit * .9) warnings.push(`${cost.format(sharedLimit - sharedDollars)} left in the shared budget`);
  for (const home of households) {
    if (home.state !== 'open') continue;
    if (home.readings >= readingLimit * .9) warnings.push(`${home.name}: ${home.readings} of ${readingLimit} readings used`);
    if (home.storageLimit && home.bytes >= home.storageLimit * .9) warnings.push(`${home.name}: ${size(home.bytes)} of ${size(home.storageLimit)} used`);
  }
  const attention = warnings.length > 0 || recentMistypes >= 5;
  return (
    <div class="service-dashboard">
      <a href={adminPages.households} class="service-panel">
        <h2>Households <Icon name="chevron" /></h2>
        <dl>
          <div><dt>Active</dt><dd>{count('open')}</dd></div>
          <div><dt>Paused</dt><dd>{count('paused')}</dd></div>
          <div><dt>Closed</dt><dd>{count('closed')}</dd></div>
        </dl>
      </a>
      <div class="service-panel service-totals">
        <h2>Across all households</h2>
        <a href={adminPages.people}>People<b>{data.people.toLocaleString()}</b></a>
        <a href={adminPages.households}>Things<b>{total('things').toLocaleString()}</b></a>
        <a href={adminPages.households}>Storage<b>{size(total('bytes'))}</b></a>
      </div>
      <a href={adminPages.households} class="service-panel">
        <h2>Claude this month <Icon name="chevron" /></h2>
        <dl>
          <div><dt>Readings</dt><dd>{total('readings').toLocaleString()}</dd></div>
          <div><dt>Cost</dt><dd>{cost.format(total('dollars'))}</dd></div>
          <div><dt>Shared</dt><dd>{cost.format(sharedDollars)} / ${sharedLimit}</dd></div>
        </dl>
      </a>
      <div class="service-panel service-checks">
        <h2 class={attention ? 'attention' : ''}><Icon name={attention ? 'attention' : 'ready'} />
          {attention ? 'Needs a look' : 'Within limits'}</h2>
        {warnings.map((warning, index) => <a key={index} href={adminPages.households}>{warning}</a>)}
        <a href={adminPages.invites} class="service-line">
          <span>{recentMistypes} mistyped {recentMistypes === 1 ? 'code' : 'codes'} in 24 hours</span><Icon name="chevron" />
        </a>
      </div>
    </div>
  );
}

function People() {
  const { data, error } = useLive(api.servicePeople, []);
  if (!data) return <Problem text={error} />;
  return (
    <ul class="service-list">
      {data.map(({ id, name, emails, homes, last }) => (
        <li class="service-panel" key={id}>
          <div class="service-line">
            <h2>{name}</h2>
            <small>{last ? `Last used ${ago(last)}` : 'Not used yet'}</small>
          </div>
          {emails.map((email) => <span key={email}>{email}</span>)}
          <ul class="service-roles">
            {homes.map((home) => (
              <li class="service-line" key={home.id}>
                <bdi>{home.name}</bdi><small>{home.role === 'owner' ? 'Owner' : 'Member'}</small>
              </li>
            ))}
            {!homes.length && <li>No household</li>}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function InvalidEntries() {
  const [pages, setPages] = useState(['']);
  const before = pages.at(-1)!;
  const { data, error } = useLive(() => api.invalidCodes(before), [before]);
  return (
    <Section title="Mistyped invite codes">
      <Problem text={error} />
      {data && !data.codes.length && <small>No mistyped codes yet.</small>}
      {!!data?.codes.length && <ul class="service-list">
        {data.codes.map((entry) => (
          <li class="service-panel service-line" key={entry.id}>
            <div><b>{entry.code}</b><small>Last tried {when.format(entry.lastAt)}</small></div>
            <div class="attempts">{entry.attempts} {entry.attempts === 1 ? 'try' : 'tries'}<small>{entry.overLimit} over limit</small></div>
          </li>
        ))}
      </ul>}
      {(pages.length > 1 || data?.next) && <div class="buttons">
        {pages.length > 1 && <button type="button" onClick={() => setPages(pages.slice(0, -1))}>Newer</button>}
        {data?.next && <button type="button" onClick={() => setPages([...pages, data.next!])}>Older</button>}
      </div>}
    </Section>
  );
}

function Household({ home, busy, change, toggle }: {
  home: ManagedHousehold;
  busy: boolean;
  change: (action: HouseholdAction) => void;
  toggle: () => void;
}) {
  const { state, restoreUntil } = home;
  const canRestore = restoreUntil !== null && restoreUntil > Date.now();
  return (
    <li class="service-panel managed-home">
      <div class="service-line">
        <h2>{home.name}</h2>
        <span class={state}>{state === 'open' ? 'Active' : state === 'paused' ? 'Paused' : 'Closed'}</span>
      </div>
      <div>
        <small>{home.owners.join(', ')} · {home.people} {home.people === 1 ? 'person' : 'people'}</small>
        <small>{restoreUntil !== null
          ? canRestore ? `Restore by ${when.format(restoreUntil)}` : 'The 14 days are up.'
          : home.last ? `Last used ${ago(home.last)}` : 'Not used yet'}</small>
      </div>
      <dl>
        <div><dt>Things</dt><dd>{home.things.toLocaleString()}</dd></div>
        <div><dt>Storage</dt><dd>{size(home.bytes)}</dd></div>
        <div><dt>Claude this month</dt><dd>{home.readings} · {cost.format(home.dollars)}</dd></div>
      </dl>
      <div class="service-line home-actions">
        <button type="button" role="switch" aria-checked={home.premium} aria-label={`Premium for ${home.name}`}
          disabled={busy} onClick={toggle}>
          {home.premium ? 'Premium on' : 'Premium off'}
        </button>
        {state !== 'closed' && <button type="button" class="link" disabled={busy} onClick={() => change('close')}>Close</button>}
        {state === 'open' && <button type="button" disabled={busy} onClick={() => change('pause')}>Pause</button>}
        {state === 'paused' && <button type="button" disabled={busy} onClick={() => change('resume')}>Resume</button>}
        {canRestore && <button type="button" disabled={busy} onClick={() => change('restore')}>Restore</button>}
      </div>
    </li>
  );
}

function Overview({ dashboard }: { dashboard: boolean }) {
  const { data, error } = useLive(api.service, []);
  const { busy, run, error: problem } = useAction();
  if (!data) return <Problem text={error} />;
  if (dashboard) return <Dashboard data={data} />;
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
    <>
      <Problem text={error || problem} reveal />
      <ul class="service-list managed-homes">
        {data.households.map((home) =>
          <Household key={home.id} home={home} busy={busy} change={(action) => change(home, action)}
            toggle={() => run(() => api.setPremium(home.id, !home.premium))} />)}
      </ul>
    </>
  );
}

function InviteCodes() {
  const { data, error } = useLive(api.startInvites, []);
  const { busy, run, error: problem } = useAction();
  const [created, setCreated] = useState<NewInvite[]>([]);
  const make = () => run(async () => {
    const invite = await api.startInvite();
    setCreated((before) => [...before, invite]);
  });
  const cancel = async (id: number) => {
    if (await ask({ question: `Cancel invite #${id}?`, note: 'The link and code will stop working.', yes: 'Cancel invite' })) {
      void run(() => api.cancelStart(id));
    }
  };
  return (
    <>
      <Problem text={error || problem} reveal />
      <div class="service-invites">
        {data && <Section title="New households" action={data.enabled &&
          <button type="button" class="primary" disabled={busy} onClick={make}>Create invite</button>}>
          <small>{data.enabled ? 'One person can start a household. The invite lasts 7 days.' : 'Invites for new households are off.'}</small>
          {!!data.invites.length && <ul class="service-list">
            {data.invites.map(({ id, expiresAt, canceledAt, usedBy, createdAt }) => {
              const outcome = usedBy ? `Used by ${usedBy}` : canceledAt ? 'Canceled' : expiresAt <= Date.now() ? 'Expired' : null;
              const invite = created.find((entry) => entry.id === id);
              return (
                <li key={id} class="service-panel">
                  <div class="service-line">
                    <b>Invite #{id}</b>
                    {outcome ? <b>{outcome}</b> : <button type="button" disabled={busy} onClick={() => cancel(id)}>Cancel</button>}
                  </div>
                  {createdAt !== null && <small>Created {when.format(createdAt)}</small>}
                  {!outcome && <small>Expires {when.format(expiresAt)}</small>}
                  {!outcome && invite && <ShareInvite invite={invite} />}
                </li>
              );
            })}
          </ul>}
        </Section>}
        <InvalidEntries />
      </div>
    </>
  );
}
