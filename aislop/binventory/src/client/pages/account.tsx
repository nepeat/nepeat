import { useContext, useEffect, useState } from 'preact/hooks';
import type { OwnAccount } from '../../shared/types.js';
import { api, leaveAfter } from '../api.js';
import { Pet } from '../cat.js';
import { ask } from '../dialog.js';
import { ago } from '../format.js';
import { useAction, useLive } from '../hooks.js';
import { Notice, PendingPage, Problem, Section, useTitle } from '../ui.js';
import { AssistantsSection } from './assistants.js';
import { HouseholdSection } from './household.js';

const NOTICES: Record<string, string> = {
  added: 'The login was added. You can use it from now on.',
  known: 'That login was already yours. Nothing changed.',
  confirmed: 'You signed in again. Now choose “Add a login” once more.',
};

export function AccountPage({ outcome }: { outcome: string | null }) {
  useTitle('Account');
  const { data: account, error, reload } = useLive(api.account, []);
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
    const note = isCurrent ? 'You will be signed out here.' : 'It will be signed out everywhere.';
    if (!(await ask({ question: `Remove ${login.email} from your account?`, note, yes: 'Remove' }))) return;
    void run(async () => {
      if (isCurrent) return leaveAfter(() => api.removeLogin(login.id));
      await api.removeLogin(login.id);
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
      <Problem text={actionError} />
      <Problem text={catError} />
      {cat !== undefined && <label class="cat-check"><input type="checkbox" checked={preference ?? !!cat} disabled={busy || preference !== undefined}
        onChange={(e) => {
          const gamification = e.currentTarget.checked;
          setPreference(gamification);
          void run(() => api.changeCat({ gamification }));
        }} />Gamification</label>}
      <HouseholdSection />
      <Section title="Logins">
        <ul class="logins">
          {account.logins.map((login) => (
            <li key={login.id}>
              <div>
                <b>{login.email || 'No email address'}</b>
                <small>
                  {login.provider}, {login.id === account.currentLogin ? 'in use here' : `used ${ago(login.lastUsedAt)}`}
                </small>
              </div>
              {account.logins.length > 1 && (
                <button type="button" disabled={busy} onClick={() => remove(login)}>
                  Remove
                </button>
              )}
            </li>
          ))}
          {account.approved.map(({ provider, email }) => (
            <li key={`${provider} ${email}`}>
              <div>
                <b>{email}</b>
                <small>{provider}, approved but not used yet</small>
              </div>
            </li>
          ))}
        </ul>
        <div class="buttons">
          {account.providers.map(({ id, name }) => (
            <button key={id} type="button" disabled={busy} onClick={() => add(id)}>
              {account.providers.length > 1 ? `Add a ${name} login` : 'Add a login'}
            </button>
          ))}
        </div>
        <p>
          <small>
            Sign in with the other account to prove it is yours. If you have been signed in for a while, you sign in again
            first.
          </small>
        </p>
      </Section>
      <AssistantsSection />
      <button type="button" class="wide" disabled={busy} onClick={signOut}>
        Sign out
      </button>
    </main>
  );
}
