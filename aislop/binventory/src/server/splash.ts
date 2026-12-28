import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context } from 'hono';
import { html } from 'hono/html';
import type { Provider } from './settings.js';

const CONTENT = '<!--content-->';

export interface Notice {
  status: 400 | 403 | 409 | 502;
  reason: string;
  detail: string;
  /** How the cats take it. See `Temper` in src/splash/motion.ts. */
  temper?: 'judging' | 'sleepy' | 'sad';
}

interface SignInPage {
  /** Where the sign-in leads. */
  returnTo: string;
  notice?: Notice;
  /** The service whose account was refused, so that its button asks for another one. */
  refusedBy?: Provider;
}

/** The page for people who are not signed in. Everything it loads is public, so nothing else may be in its directory. */
export function openSplash(directory: string, providers: readonly Provider[]) {
  const page = readFileSync(join(directory, 'index.html'), 'utf8');
  if (!page.includes(CONTENT)) throw new Error(`${directory}/index.html has no place for the content`);

  const files = new Hono();
  files.get(
    '/:file{[\\w-]+\\.(js|svg|woff2)}',
    serveStatic({
      root: directory,
      rewriteRequestPath: (path) => path.replace(/^\/splash/, ''),
      onFound: (_, c) => c.header('cache-control', 'public, max-age=31536000, immutable'),
    }),
  );

  const sadCat = html`<svg aria-hidden="true" viewBox="0 0 64 60" width="60" height="56" fill="none" stroke="#14181a" stroke-width="3" stroke-linecap="round">
    <path fill="#f5ac55" d="M5 31 7 7Q7 3 11 6L23 15Q32 12 41 15L53 6Q57 3 57 7L59 31Q62 54 32 54T5 31Z"/>
    <path d="m15 24 9-4m16 0 9 4"/>
    <g stroke="none">
      <path fill="#ffb8af" d="M11 11l8 6-9 6zM53 11l-8 6 9 6z"/>
      <path fill="#ffeacb" d="M11 41q21-12 42 0-4 12-21 12T11 41"/>
    </g>
    <path stroke="#b55c24" d="M27 16v3m5-4v5m5-4v3"/>
    <g fill="#9fe6c4" stroke-width="2.3"><circle cx="20" cy="32" r="7"/><circle cx="44" cy="32" r="7"/></g>
    <g stroke="none">
      <g fill="#272438"><circle cx="21" cy="31" r="5.1"/><circle cx="43" cy="31" r="5.1"/></g>
      <g fill="white"><circle cx="19" cy="29" r="2.3"/><circle cx="41" cy="29" r="2.3"/><circle cx="23" cy="33" r="1"/><circle cx="45" cy="33" r="1"/></g>
    </g>
    <path fill="#97dcff" stroke="#3788ba" stroke-width="1.4" d="M15 38q-6 8 0 8t0-8M49 38q-6 8 0 8t0-8"/>
    <path fill="#ff9199" stroke-width="1.5" d="M29 37h6l-3 3z"/>
    <path stroke-width="2.2" d="M27 46q5-6 10 0"/>
  </svg>`;
  const answer = async (c: Context, notice: Notice | undefined, next: ReturnType<typeof html>) => {
    const content = await html`${
      notice &&
      html`<section data-temper="${notice.temper ?? ''}" role="alert" id="reason">
        ${notice.temper === 'sad' && sadCat}<h2>${notice.reason}</h2><p>${notice.detail}</p>
      </section>`
    }${next}`;
    return c.html(page.replace(CONTENT, () => String(content)), notice?.status ?? 200);
  };

  /** What this field opens may show a player, see `src/splash/player.ts`. Other pages may not. */
  const field = (c: Context, retry = false) => {
    c.header('content-security-policy', 'frame-src https://www.youtube-nocookie.com');
    return html`
    <form class="invite" method="post" action="/auth/invite" autocomplete="off">
      <label for="code">Invite code</label>
      <input id="code" name="code" type="text" placeholder="Code or invite link" spellcheck="false"
        autocapitalize="characters" autocorrect="off" ${retry ? html`autofocus aria-describedby="reason"` : ''} />
      <input class="button" type="submit" value="Check code" />
    </form>`;
  };
  const about = (c: Context) => answer(c, undefined, html`
    <section class="about">
      <h2>About binventory</h2>
      <p>I’m nepeat. I run this for friends, not as a company.</p>
      <p>Everyone in your household can see and edit the inventory, see past invite codes and share open ones.
        Owners can see your sign-in email. Premium goes with the household.</p>
      <p>My admin pages show your name, sign-in email, households, last visit and usage numbers, not your things.
        Because I run the site, I can still read your inventory, photos and backups.</p>
      <h2>Reading a label or receipt</h2>
      <p>When you ask for a reading, binventory sends the photo or document to Anthropic’s Claude.</p>
      <h2>Backups</h2>
      <p>I can go back up to 30 days. A restore can lose about the last five minutes of changes.
        I back up files daily, so recent photos may be missing. Deleted things can stay in backups for up to 32 days.</p>
      <h2>Leaving</h2>
      <p>Copy what you want to keep first. There’s no way to download everything at once yet.</p>
      <p>Go to <b>Account → People and settings → Leave household</b>. If you’re the last owner,
        hand over ownership or close the household. Closing ends everyone’s access but doesn’t erase the inventory.</p>
    </section>`);
  const aboutLink = html`<a href="/about" target="_blank" rel="noreferrer">About binventory</a>`;
  const back = html`<a href="/">Back to login</a>`;
  const enterInvite = (c: Context) =>
    answer(c, undefined, html`<noscript>Paste your invite link or type the code after the #.</noscript>${field(c)}${back}`);
  const offerInvite = (c: Context, inviter: string, household: string, code: string) =>
    answer(c, undefined, html`
      <section class="offer"><h2>${inviter} invited you to <bdi>${household}</bdi></h2>
        <p>Join to see and update everything in it.</p>${aboutLink}</section>
      <form method="post" action="/auth/invite" autocomplete="off">
        <input type="hidden" name="code" value="${code}" />
        <button name="join" value="1">Login with ${providers[0]!.name}</button>
      </form>${back}`);
  const offerHousehold = (c: Context, inviter: string, code: string) =>
    answer(c, undefined, html`
      <section class="offer"><h2>${inviter} invited you to start a household</h2>
        <p>You’ll be its first owner.</p>${aboutLink}</section>
      <form class="invite start-home" method="post" action="/auth/invite" autocomplete="off">
        <input type="hidden" name="code" value="${code}" />
        <label for="name">Household name</label>
        <input id="name" type="text" name="name" placeholder="Elm Street" maxlength="80" required pattern=".*\\S.*" />
        <label for="country">Country</label>
        <input id="country" type="text" name="country" autocomplete="country-name" placeholder="United States" maxlength="80" required pattern=".*\\S.*" />
        <button name="join" value="1">Login with ${providers[0]!.name}</button>
      </form>${back}`);
  const refuseInvite = (c: Context, reason: string) =>
    answer(c, {
      status: 403, reason, temper: 'sad',
      detail: 'Check the code or ask for a new invite.',
    }, html`${field(c, true)}${back}`);

  const askToSignIn = (c: Context, { returnTo, notice, refusedBy }: SignInPage) => {
    const label = ({ id, name }: Provider) => (id === refusedBy?.id ? `Pick another ${name} account` : `Login with ${name}`);
    return answer(
      c,
      notice,
      html`<form action="/auth/sign-in"><input type="hidden" name="to" value="${returnTo}" />${providers.map(
        (provider) => html`<button name="with" value="${provider.id}">${label(provider)}</button>`,
      )}</form>
      <details><summary>Have an invite code?</summary>${field(c)}</details>`,
    );
  };

  const sendBack = (c: Context, notice: Notice, { href, text }: { href: string; text: string }) =>
    answer(c, notice, html`<a class="button" href="${href}">${text}</a>`);

  return { files, about, askToSignIn, sendBack, enterInvite, offerInvite, offerHousehold, refuseInvite };
}

export type Splash = ReturnType<typeof openSplash>;
