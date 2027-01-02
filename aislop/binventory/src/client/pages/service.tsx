import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { adminPages, type HouseholdAction, type ManagedHousehold, type ManagedPerson } from '../../shared/operator.js';
import { api } from '../api.js';
import { UpdateButton } from '../app-controls.js';
import { ask } from '../dialog.js';
import { ago } from '../format.js';
import { useAction } from '../hooks.js';
import { loadVisited, own, useOnce, useOwn } from '../server.js';
import { Icon, type IconName } from '../icons.js';
import { loadPart } from '../parts.js';
import { RETURNED } from '../returns.js';
import { currentVisit, useUrl } from '../router.js';
import { Problem, Section, useTitle } from '../ui.js';
import { useWide } from '../wide/use-wide.js';
import { InviteList, RECENT_INVITES } from './household.js';

const line = 'flex items-center justify-between gap-3 *:last:text-right';
const card = 'min-w-0 rounded-md bg-surface p-(--gap)';
const panel = `grid gap-3 ${card}`;
const list = 'grid items-start gap-(--gap)';
const cards = `${list} min-[40rem]:grid-cols-[repeat(auto-fit,minmax(min(19rem,100%),1fr))]`;
const name = 'text-sm text-quiet';
const value = 'm-0 block font-condensed leading-tight font-semibold text-ink tabular-nums';
const amounts = 'grid grid-cols-[1fr_1fr_1.3fr] gap-2';
const amount = `${value} text-[1.35rem] low:text-xl min-[40rem]:text-[clamp(1.25rem,3vw,1.6rem)] desk:text-3xl`;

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
  [adminPages.households, 'home', 'Spaces'],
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
  useEffect(loadVisited, [currentVisit()]);
  const wide = useWide();
  const isGame = pathname === adminPages.game;
  const title = isGame ? 'Game' : pages.find(([href]) => href === pathname)![2];
  useTitle(`${title} · Admin`);
  const isDashboard = pathname === adminPages.dashboard;
  const isPreview = isGame || pathname === adminPages.preview;
  // The preview is cut off from everything real, so it always begins and ends with a page of its own.
  const targetOf = (href: string) => isPreview || href === adminPages.preview ? '_self' : undefined;
  // On a phone the bar is full, so the way to the preview is on the dashboard.
  const isOpen = (href: string) => pathname === href || (isPreview && href === (wide ? adminPages.preview : adminPages.dashboard));
  const tab = 'flex max-w-[9rem] flex-1 flex-col items-center justify-center gap-1 border-t-4 border-transparent py-2 font-condensed text-[length:clamp(0.78rem,(100vw-var(--inset-left)-var(--inset-right))*0.036,1rem)] leading-tight font-semibold whitespace-nowrap text-quiet no-underline aria-[current]:border-label aria-[current]:text-ink';
  const page = `mx-auto w-full max-w-[68rem] overflow-y-auto p-(--gap) wrap-anywhere [--gap:1rem] min-[40rem]:[--gap:1.25rem] [&_h2]:leading-tight [&_small]:block ${
    wide ? 'desk:p-6' : 'pr-[max(var(--gap),var(--inset-right))]! pl-[max(var(--gap),var(--inset-left))]!'}`;
  const nav = (
    <nav aria-label="Admin" class={wide ? undefined : 'flex justify-center border-t border-line bg-surface pr-(--inset-right) pb-[max(var(--inset-bottom),var(--keyboard,0px))] pl-(--inset-left)'}>
      {pages.filter(([href]) => wide || href !== adminPages.preview).map(([href, icon, name, label = name]) => (
        <a key={href} href={href} target={targetOf(href)} class={wide ? undefined : tab}
          aria-current={pathname === href ? 'page' : isOpen(href) ? 'true' : undefined}>
          <Icon name={icon} />{label}
        </a>
      ))}
      <a href="/" target="_self" class={wide ? 'mt-4 border-t border-t-line pt-4!' : tab}><Icon name="back" />Inventory</a>
    </nav>
  );
  const head = (
    <div class={`service-line ${isPreview ? '' : 'mb-(--gap)'} ${line}`}>
      <div>{!wide && <strong class="font-condensed font-semibold text-quiet">Admin</strong>}<h1 class={isPreview ? undefined : `m-0 ${isDashboard ? 'low:text-2xl' : ''}`}>{title}</h1></div>
      <div class="flex items-center gap-4 [&>a]:font-condensed [&>a]:text-lg [&>a]:leading-tight [&>a]:font-semibold">
        {!wide && isDashboard && <a href={adminPages.preview} target="_self">UX Preview</a>}
        {isPreview && <a href={isGame ? adminPages.preview : adminPages.game} target="_self">{isGame ? 'UX Preview' : 'Game'}</a>}
        <ServiceUpdate />
      </div>
    </div>
  );
  return (
    <div class={wide ? 'desk service-desk' : 'service-phone grid h-dvh grid-rows-[minmax(0,1fr)_auto] [#app>&]:px-0 [#app>&]:pt-(--inset-top) [#app>&]:pb-0'}>
      {wide && <aside class="side"><strong class="wordmark">Admin</strong>{nav}</aside>}
      {isPreview ? <Preview isGame={isGame} look={page}>{head}</Preview> : (
        <main class={`${page} ${isDashboard ? 'low:[--gap:0.875rem]' : ''}`} key={pathname}>
          {head}
          {pathname === adminPages.invites ? <InviteCodes />
            : pathname === adminPages.people ? <People />
            : <Overview dashboard={isDashboard} />}
        </main>
      )}
      {!wide && nav}
    </div>
  );
}

const loadPreview = () => loadPart(() => import('../ux-preview/page.js')).then(({ UxPreview }) => ({ Content: UxPreview }));
const loadGame = () => loadPart(() => import('../ux-preview/game.js')).then(({ Game }) => ({ Content: Game }));

function Preview({ isGame, look, children }: { isGame: boolean; look: string; children: ComponentChildren }) {
  const { data, error } = useOnce<Awaited<ReturnType<typeof loadGame | typeof loadPreview>>>(['preview', isGame], isGame ? loadGame : loadPreview);
  if (data) return <data.Content>{children}</data.Content>;
  return <main class={look}>{children}{error ? <Problem text={error} /> : <p role="status">Loading…</p>}</main>;
}

const Amounts = ({ of }: { of: [string, ComponentChildren][] }) => (
  <dl class={amounts}>
    {of.map(([what, number]) => <div key={what}><dt class={name}>{what}</dt><dd class={amount}>{number}</dd></div>)}
  </dl>
);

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
  const area = `grid ${card} min-[40rem]:content-between min-[40rem]:gap-4 low:gap-2 desk:p-6`;
  const totals = [
    ['People', data.people.toLocaleString(), adminPages.people],
    ['Things', total('things').toLocaleString(), adminPages.households],
    ['Storage', size(total('bytes')), adminPages.households],
  ] as const;
  const quietLink = 'no-underline hover:underline';
  const heading = 'flex items-center gap-2 low:text-lg';
  return (
    <div class="grid items-start gap-3 min-[40rem]:grid-cols-2 min-[40rem]:items-stretch min-[40rem]:gap-(--gap) [&_.icon]:size-5">
      <a href={adminPages.households} class={`${area} gap-3 ${quietLink}`}>
        <h2 class={`${heading} justify-between`}>Spaces <Icon name="chevron" /></h2>
        <Amounts of={[['Active', count('open')], ['Paused', count('paused')], ['Closed', count('closed')]]} />
      </a>
      <div class={`${area} grid-cols-[1fr_1fr_1.3fr] gap-2`}>
        <h2 class="col-span-full hidden min-[40rem]:block">Across all spaces</h2>
        {totals.map(([what, number, href]) => (
          <a key={what} href={href} class={`${name} ${quietLink}`}>{what}<b class={amount}>{number}</b></a>
        ))}
      </div>
      {data.claude && <a href={adminPages.households} class={`${area} gap-3 ${quietLink}`}>
        <h2 class={`${heading} justify-between`}>Claude this month <Icon name="chevron" /></h2>
        <Amounts of={[['Readings', total('readings').toLocaleString()], ['Cost', cost.format(total('dollars'))],
          ['Shared', `${cost.format(sharedDollars)} / $${sharedLimit}`]]} />
      </a>}
      <div class={`${area} gap-3 low:text-sm`}>
        <h2 class={`${heading} ${attention ? '[&>.icon]:text-warn' : '[&>.icon]:text-good'}`}><Icon name={attention ? 'attention' : 'ready'} />
          {attention ? 'Needs a look' : 'Within limits'}</h2>
        {warnings.map((warning, index) => <a key={index} class="text-warn" href={adminPages.households}>{warning}</a>)}
        <a href={adminPages.invites} class={`${line} ${quietLink}`}>
          <span>{recentMistypes} mistyped {recentMistypes === 1 ? 'code' : 'codes'} in 24 hours</span><Icon name="chevron" />
        </a>
      </div>
    </div>
  );
}

function People() {
  const { data, error } = useOwn(own(['service', 'people'], api.servicePeople));
  if (!data) return <Problem text={error} />;
  return (
    <ul class={cards}>
      {data.map(({ id, name, emails, homes, last }) => (
        <li class={panel} key={id}>
          <div class={line}>
            <h2>{name}</h2>
            <small class="flex-none">{last ? `Last used ${ago(last)}` : 'Not used yet'}</small>
          </div>
          {emails.map((email) => <span key={email}>{email}</span>)}
          <ul class="service-roles space-y-2 border-t border-line pt-3">
            {homes.map((home) => (
              <li class={line} key={home.id}>
                <div>#{home.id} · <bdi>{home.name}</bdi><small>Owned by {addresses(data, home.id)}</small></div>
                <small class="flex-none">{{ owner: 'Owner', writer: 'Writer', member: 'Member' }[home.role]}</small>
              </li>
            ))}
            {!homes.length && <li>Not in any space</li>}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function InvalidEntries() {
  const [pages, setPages] = useState(['']);
  const before = pages.at(-1)!;
  const { data, error } = useOwn(own(['service', 'codes', before], async () => ({ ...await api.invalidCodes(before), before })), 'asked');
  return (
    <Section title="Mistyped invite codes">
      <Problem text={error} />
      {data && !data.codes.length && <small>No mistyped codes yet.</small>}
      {!!data?.codes.length && <ul class={list}>
        {data.codes.map((entry) => (
          <li class={`${line} ${card}`} key={entry.id}>
            <div><b>{entry.code}</b><small>Last tried {when.format(entry.lastAt)}</small></div>
            <div class="flex-none">{entry.attempts} {entry.attempts === 1 ? 'try' : 'tries'}<small>{entry.overLimit} over limit</small></div>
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

const stateLook = { open: 'text-good', paused: 'text-warn', closed: 'text-bad' };

function Household({ home, claude, busy, change, toggle, toggleSignIn }: {
  home: Home;
  claude: boolean;
  busy: boolean;
  change: (action: HouseholdAction) => void;
  toggle: () => void;
  toggleSignIn: () => void;
}) {
  const { state, restoreUntil } = home;
  const facts = [
    ['Things', home.things.toLocaleString()],
    ['Storage', size(home.bytes)],
    ...(claude ? [['Claude this month', `${home.readings} · ${home.budget
      ? `${cost.format(home.budget.dollars)} / $${home.budget.limit}` : cost.format(home.dollars)}`] as const] : []),
  ] as const;
  const canRestore = restoreUntil !== null && restoreUntil > Date.now();
  return (
    <li class={`managed-home ${panel}`}>
      <div class={line}>
        <h2>#{home.id} · <bdi>{home.name}</bdi></h2>
        <span class={`font-condensed leading-tight font-semibold ${stateLook[state]}`}>{state === 'open' ? 'Active' : state === 'paused' ? 'Paused' : 'Closed'}</span>
      </div>
      <div>
        <bdi>{home.ownerEmails}</bdi>
        <small>{home.owners.join(', ')} · {home.people} {home.people === 1 ? 'person' : 'people'}</small>
        <small>{restoreUntil !== null
          ? canRestore ? `Restore by ${when.format(restoreUntil)}` : 'The 14 days are up.'
          : home.last ? `Last used ${ago(home.last)}` : 'Not used yet'}</small>
      </div>
      <dl class="my-0.5 grid grid-cols-[1fr_1fr_auto] gap-2 border-0 border-y border-line py-3">
        {facts.map(([what, number]) => <div key={what}><dt class={name}>{what}</dt><dd class={`${value} text-lg`}>{number}</dd></div>)}
      </dl>
      <div class="flex flex-wrap items-center gap-3 [&_button]:flex-none [&_button:not(.link)]:px-3">
        <div class="mr-auto flex flex-wrap gap-3"><button type="button" role="switch" class="min-w-[6.5rem] aria-checked:bg-label aria-checked:text-on-label" aria-checked={home.premium} aria-label={`Premium for ${home.name}, #${home.id}, ${home.ownerEmails}`}
          disabled={busy} onClick={toggle}>
          {home.premium ? 'Premium on' : 'Premium off'}
        </button>
        {home.ownSignIn !== undefined && <button type="button" role="switch" class="aria-checked:bg-label aria-checked:text-on-label" aria-checked={home.ownSignIn} aria-label={`Own sign-in for ${home.name}, #${home.id}`}
          disabled={busy} onClick={toggleSignIn}>
          {home.ownSignIn ? 'Own sign-in on' : 'Own sign-in off'}
        </button>}</div>
        <div class="ml-auto flex items-center gap-3">
        {state !== 'closed' && <button type="button" class="link" disabled={busy} onClick={() => change('close')}>Close</button>}
        {state === 'open' && <button type="button" disabled={busy} onClick={() => change('pause')}>Pause</button>}
        {state === 'paused' && <button type="button" disabled={busy} onClick={() => change('resume')}>Resume</button>}
        {canRestore && <button type="button" disabled={busy} onClick={() => change('restore')}>Restore</button>}
        </div>
      </div>
    </li>
  );
}

function Overview({ dashboard }: { dashboard: boolean }) {
  const { data, error } = useOwn(own(['service', 'overview'], overview));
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
  const toggleSignIn = async (home: Home) => {
    if (await ask({
      question: `${home.ownSignIn ? 'Remove' : 'Allow'} own sign-in for #${home.id} · ${home.name}?`,
      note: home.ownSignIn ? 'Everyone who came in this way is signed out, and its settings are deleted.' : home.ownerEmails,
      yes: home.ownSignIn ? 'Remove' : 'Allow', isHarmless: !home.ownSignIn,
    })) void run(() => api.allowOwnSignIn(home.id, !home.ownSignIn));
  };
  const change = async (home: Home, action: HouseholdAction) => {
    const closing = action === 'close';
    if ((closing || action === 'pause') && !await ask({
      question: `${closing ? 'Close' : 'Pause'} #${home.id} · ${home.name}?`,
      note: `${home.ownerEmails} · ` + (closing ? 'Everyone loses access and open invites are canceled. You can restore the space for 14 days.'
        : 'Nobody can get in until you resume. Everything stays in place.'),
      yes: closing ? 'Close space' : 'Pause space',
    })) return;
    void run(() => api.manageHome(home.id, action));
  };
  return (
    <>
      <Problem text={error || problem} reveal />
      <ul class={cards}>
        {data.households.map((home) =>
          <Household key={home.id} home={home} claude={data.claude} busy={busy} change={(action) => change(home, action)}
            toggle={() => toggle(home)} toggleSignIn={() => toggleSignIn(home)} />)}
      </ul>
    </>
  );
}

function InviteCodes() {
  const [limit, setLimit] = useState(RECENT_INVITES);
  const { data, error, reload } = useOwn(own(['service', 'invites', limit], () => api.startInvites(limit)), 'asked');
  const { busy, run, error: problem } = useAction();
  return (
    <>
      <Problem text={error || problem} reveal />
      <div class="grid items-start gap-(--gap) *:m-0 *:grid *:items-start *:gap-(--gap) min-[40rem]:grid-cols-2 [&_.buttons]:mt-0 [&_.invite-history]:mt-0">
        {data && <Section title="New spaces" action={data.enabled &&
          <button type="button" class="primary" disabled={busy} onClick={() => run(api.startInvite)}>Create invite</button>}>
          <small>{data.enabled ? 'One person can start a space. The invite lasts 7 days.' : 'Invites for new spaces are off.'}</small>
          <InviteList rows={data.invites} total={data.total} limit={limit} setLimit={setLimit} reload={reload} revoke={api.cancelStart} />
        </Section>}
        <InvalidEntries />
      </div>
    </>
  );
}
