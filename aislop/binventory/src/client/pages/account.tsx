import { Gamification } from '@aislop/frontend/controls';
import { useContext, useEffect, useState } from 'preact/hooks';
import type { OwnAccount } from '../../shared/types.js';
import { api, leaveAfter } from '../api.js';
import { Pet } from '../cat.js';
import { ask } from '../dialog.js';
import { ago } from '../format.js';
import { useAction } from '../hooks.js';
import { queries, useOwn } from '../server.js';
import { Notice, PendingPage, Problem, Section, useTitle } from '../ui.js';
import { AssistantsSection, Login } from './assistants.js';
import { HouseholdSection } from './household.js';

const NOTICES: Record<string, string> = {
  added: 'The login was added. You can use it from now on.',
  known: 'That login was already yours. Nothing changed.',
  confirmed: 'You signed in again. Add or remove the login now.',
};

export function AccountPage({ outcome }: { outcome: string | null }) {
  useTitle('Account');
  const { data: account, error, reload } = useOwn(queries.account);
  const { busy, error: actionError, run } = useAction();
  const { cat, error: catError } = useContext(Pet);
  const [preference, setPreference] = useState<boolean>();
  useEffect(() => {
    if (preference === !!cat || actionError || catError) setPreference(undefined);
  }, [cat, preference, actionError, catError]);
  const notice = outcome && NOTICES[outcome];
  if (!account) return <PendingPage error={error} />;

  const add = (provider: string) => run(async () => location.assign((await api.addLogin(provider)).location));
  const remove = async (login: OwnAccount['logins'][number]) => {
    const isCurrent = login.id === account.currentLogin;
    const assistants = new Intl.ListFormat('en').format(login.assistants);
    const note = `${isCurrent ? 'You will be signed out here.' : 'It will be signed out everywhere.'}${assistants && ` This also disconnects ${assistants}.`}`;
    if (!(await ask({ question: `Remove ${login.email} from your account?`, note, yes: 'Remove' }))) return;
    void run(async () => {
      if (isCurrent) return leaveAfter(() => api.removeLogin(login.id));
      const first = await api.removeLogin(login.id);
      if (first) return location.assign(first.location);
      await reload();
    });
  };
  const signOut = () => run(() => leaveAfter(api.signOut));

  return (
    <main>
      <div class="section-head">
        <h1>{account.name}</h1>
        <a class="button link" href="/about" target="_blank" rel="noreferrer">About binventory</a>
      </div>
      {notice && <Notice tone="good">{notice}</Notice>}
      <Problem text={actionError ?? (outcome === 'remembered' ? 'That service did not ask you to sign in again. Sign in with another login first.' : undefined)} />
      <Problem text={catError} />
      {cat !== undefined && <Gamification class="cat-check" checked={preference ?? !!cat} disabled={busy || preference !== undefined}
        onChange={(gamification) => {
          setPreference(gamification);
          void run(() => api.changeCat({ gamification }));
        }} />}
      <HouseholdSection />
      <Section title="Logins">
        <ul>
          {account.logins.map((login) => (
            <Login key={login.id} action={!account.limited && (login.space || account.logins.filter(({ space }) => !space).length > 1) && (
              <button type="button" disabled={busy} onClick={() => remove(login)}>
                Remove
              </button>
            )}>
              <b>{login.email || 'No email address'}</b>
              <small>
                {login.provider}{login.space && ` for ${login.space}`}, {login.id === account.currentLogin ? 'in use here' : `used ${ago(login.lastUsedAt)}`}
              </small>
            </Login>
          ))}
          {account.approved.map(({ provider, email }) => (
            <Login key={`${provider} ${email}`}>
              <b>{email}</b>
              <small>{provider}, approved but not used yet</small>
            </Login>
          ))}
        </ul>
        {account.providers.length > 0 && <div class="buttons">
          {account.providers.map(({ id, name, space }) => (
            <button key={id} type="button" disabled={busy} onClick={() => add(id)}>
              {account.providers.length > 1 ? `Add ${name} login${space ? ` for ${space}` : ''}` : 'Add a login'}
            </button>
          ))}
        </div>}
      </Section>
      <AssistantsSection />
      <button type="button" class="wide" disabled={busy} onClick={signOut}>
        Sign out
      </button>
    </main>
  );
}
