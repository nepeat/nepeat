import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { adminPages, type HouseholdAction, type ManagedHousehold, type ManagedPerson } from '../../shared/operator.js';
import { api } from '../api.js';
import { UpdateButton } from '../app-controls.js';
import { ask } from '../dialog.js';
import { ago } from '../format.js';
import { useAction, useLive, useLoad } from '../hooks.js';
import { Icon, type IconName } from '../icons.js';
import { loadPart } from '../parts.js';
import { RETURNED } from '../returns.js';
import { useUrl } from '../router.js';
import { Problem, Section, useTitle } from '../ui.js';
import { useWide } from '../wide/use-wide.js';
import { InviteList, RECENT_INVITES } from './household.js';
import './service.css';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const cost = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const size = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB`
  : bytes > 0 && bytes < 1e6 ? '<1 MB' : `${Math.round(bytes / 1e6)} MB`;

const addresses = (people: ManagedPerson[], id: number) => people
  .filter(({ homes }) => homes.some((home) => home.id === id && home.role === 'owner'))
  .flatMap(({ emails }) => emails).join(', ') || 'No sign-in address';

type Home = ManagedHousehold & { ownerEmails: string };

async function overview() {
  const [data, people] = await Promise.all([api.service(), api.servicePeople()]);
  return { ...data, households: data.households.map((home) => ({ ...home, ownerEmails: addresses(people, home.id) })) };
}

const pages: [string, IconName, string, string?][] = [
  [adminPages.dashboard, 'types', 'Dashboard'],
  [adminPages.households, 'home', 'Households'],
  [adminPages.people, 'account', 'People'],
  [adminPages.invites, 'key', 'Invite Codes', 'Invites'],
  [adminPages.preview, 'labels', 'UX Preview'],
];

function ServiceUpdate() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const check = () => {
      if (document.hidden) return;
      void api.serviceBuild().then((build) => setAvailable(build !== (import.meta.env.VITE_BUILD || 'local'))).catch(() => undefined);
    };
    const refresh = () => {
      if (document.hidden) return;
      check();
      dispatchEvent(new Event(RETURNED));
    };
    check();
    const timer = setInterval(check, 60_000);
    addEventListener('online', refresh);
    addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      removeEventListener('online', refresh);
      removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return <UpdateButton available={available} />;
}

export function ServicePage() {
  const { pathname } = useUrl();
  const wide = useWide();
  const isGame = pathname === adminPages.game;
  const title = isGame ? 'Game' : pages.find(([href]) => href === pathname)![2];
  useTitle(`${title} · Admin`);
  const isPreview = isGame || pathname === adminPages.preview;
  // The preview is cut off from everything real, so it always begins and ends with a page of its own.
  const targetOf = (href: string) => isPreview || href === adminPages.preview ? '_self' : undefined;
  // On a phone the bar is full, so the way to the preview is on the dashboard.
  const isOpen = (href: string) => pathname === href || (isPreview && href === (wide ? adminPages.preview : adminPages.dashboard));
  const nav = (
    <nav aria-label="Admin">
      {pages.filter(([href]) => wide || href !== adminPages.preview).map(([href, icon, name, label = name]) => (
        <a key={href} href={href} target={targetOf(href)} aria-current={pathname === href ? 'page' : isOpen(href) ? 'true' : undefined}>
          <Icon name={icon} />{label}
        </a>
      ))}
      <a href="/" target="_self"><Icon name="back" />Inventory</a>
    </nav>
  );
  const head = (
    <div class="service-line">
      <div>{!wide && <strong class="service-label">Admin</strong>}<h1>{title}</h1></div>
      <div class="service-tools">
        {!wide && pathname === adminPages.dashboard && <a href={adminPages.preview} target="_self">UX Preview</a>}
        {isPreview && <a href={isGame ? adminPages.preview : adminPages.game} target="_self">{isGame ? 'UX Preview' : 'Game'}</a>}
        <ServiceUpdate />
      </div>
    </div>
  );
  return (
    <div class={wide ? 'desk service-desk' : 'service-phone'}>
      {wide && <aside class="side"><strong class="wordmark">Admin</strong>{nav}</aside>}
      {isPreview ? <Preview isGame={isGame}>{head}</Preview> : (
        <main class="service" key={pathname}>
          {head}
          {pathname === adminPages.invites ? <InviteCodes />
            : pathname === adminPages.people ? <People />
            : <Overview dashboard={pathname === adminPages.dashboard} />}
        </main>
      )}
      {!wide && nav}
    </div>
  );
}

const loadPreview = () => loadPart(() => import('../ux-preview/page.js')).then(({ UxPreview }) => ({ Content: UxPreview }));
const loadGame = () => loadPart(() => import('../ux-preview/game.js')).then(({ Game }) => ({ Content: Game }));

function Preview({ isGame, children }: { isGame: boolean; children: ComponentChildren }) {
  const { data, error } = useLoad(isGame ? loadGame : loadPreview, []);
  if (data) return <data.Content>{children}</data.Content>;
  return <main class="service">{children}{error ? <Problem text={error} /> : <p role="status">Loading…</p>}</main>;
}

function Dashboard({ data }: { data: Awaited<ReturnType<typeof overview>> }) {
  const { households, sharedDollars, sharedLimit, readingLimit, recentMistypes } = data;
  const count = (state: ManagedHousehold['state']) => households.filter((home) => home.state === state).length;
  const total = (field: 'things' | 'bytes' | 'readings' | 'dollars') => households.reduce((sum, home) => sum + home[field], 0);
  const warnings: string[] = [];
  if (sharedDollars >= sharedLimit * .9) warnings.push(`${cost.format(sharedLimit - sharedDollars)} left in the shared budget`);
  for (const home of households) {
    if (home.state !== 'open') continue;
    const who = `#${home.id} · ${home.ownerEmails} · ${home.name}`;
    if (home.readings >= readingLimit * .9) warnings.push(`${who}: ${home.readings} of ${readingLimit} readings`);
    if (home.budget && home.budget.dollars >= home.budget.limit * .9) {
      warnings.push(`${who}: ${cost.format(home.budget.dollars)} of $${home.budget.limit}`);
    }
    if (home.storageLimit && home.bytes >= home.storageLimit * .9) warnings.push(`${who}: ${size(home.bytes)} of ${size(home.storageLimit)} used`);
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
                <div>#{home.id} · <bdi>{home.name}</bdi><small>Owned by {addresses(data, home.id)}</small></div>
                <small>{home.role === 'owner' ? 'Owner' : 'Member'}</small>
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
  const { data, error } = useLive(async () => ({ ...await api.invalidCodes(before), before }), [before]);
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
        {data?.next && <button type="button" disabled={before !== data.before} onClick={() => setPages([...pages, data.next!])}>Older</button>}
      </div>}
    </Section>
  );
}

function Household({ home, busy, change, toggle }: {
  home: Home;
  busy: boolean;
  change: (action: HouseholdAction) => void;
  toggle: () => void;
}) {
  const { state, restoreUntil } = home;
  const canRestore = restoreUntil !== null && restoreUntil > Date.now();
  return (
    <li class="service-panel managed-home">
      <div class="service-line">
        <h2>#{home.id} · <bdi>{home.name}</bdi></h2>
        <span class={state}>{state === 'open' ? 'Active' : state === 'paused' ? 'Paused' : 'Closed'}</span>
      </div>
      <div>
        <bdi>{home.ownerEmails}</bdi>
        <small>{home.owners.join(', ')} · {home.people} {home.people === 1 ? 'person' : 'people'}</small>
        <small>{restoreUntil !== null
          ? canRestore ? `Restore by ${when.format(restoreUntil)}` : 'The 14 days are up.'
          : home.last ? `Last used ${ago(home.last)}` : 'Not used yet'}</small>
      </div>
      <dl>
        <div><dt>Things</dt><dd>{home.things.toLocaleString()}</dd></div>
        <div><dt>Storage</dt><dd>{size(home.bytes)}</dd></div>
        <div><dt>Claude this month</dt><dd>{home.readings} · {home.budget
          ? `${cost.format(home.budget.dollars)} / $${home.budget.limit}` : cost.format(home.dollars)}</dd></div>
      </dl>
      <div class="service-line home-actions">
        <button type="button" role="switch" aria-checked={home.premium} aria-label={`Premium for ${home.name}, #${home.id}, ${home.ownerEmails}`}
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
  const { data, error } = useLive(overview, []);
  const { busy, run, error: problem } = useAction();
  if (!data) return <Problem text={error} />;
  if (dashboard) return <Dashboard data={data} />;
  const toggle = async (home: Home) => {
    const yes = home.premium ? 'Turn off' : 'Turn on';
    if (await ask({
      question: `Turn premium ${home.premium ? 'off' : 'on'} for #${home.id} · ${home.name}?`,
      note: home.ownerEmails, yes, isHarmless: true,
    })) void run(() => api.setPremium(home.id, !home.premium));
  };
  const change = async (home: Home, action: HouseholdAction) => {
    const closing = action === 'close';
    if ((closing || action === 'pause') && !await ask({
      question: `${closing ? 'Close' : 'Pause'} #${home.id} · ${home.name}?`,
      note: `${home.ownerEmails} · ` + (closing ? 'Everyone loses access and open invites are canceled. You can restore the household for 14 days.'
        : 'Nobody can get in until you resume. Everything stays in place.'),
      yes: closing ? 'Close household' : 'Pause household',
    })) return;
    void run(() => api.manageHome(home.id, action));
  };
  return (
    <>
      <Problem text={error || problem} reveal />
      <ul class="service-list managed-homes">
        {data.households.map((home) =>
          <Household key={home.id} home={home} busy={busy} change={(action) => change(home, action)}
            toggle={() => toggle(home)} />)}
      </ul>
    </>
  );
}

function InviteCodes() {
  const [limit, setLimit] = useState(RECENT_INVITES);
  const { data, error, reload } = useLive(() => api.startInvites(limit), [limit]);
  const { busy, run, error: problem } = useAction();
  return (
    <>
      <Problem text={error || problem} reveal />
      <div class="service-invites">
        {data && <Section title="New households" action={data.enabled &&
          <button type="button" class="primary" disabled={busy} onClick={() => run(api.startInvite)}>Create invite</button>}>
          <small>{data.enabled ? 'One person can start a household. The invite lasts 7 days.' : 'Invites for new households are off.'}</small>
          <InviteList rows={data.invites} total={data.total} limit={limit} setLimit={setLimit} reload={reload} revoke={api.cancelStart} />
        </Section>}
        <InvalidEntries />
      </div>
    </>
  );
}
