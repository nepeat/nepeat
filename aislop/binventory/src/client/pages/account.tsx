import type { OwnAccount } from '../../shared/types.js';
import { api } from '../api.js';
import { ago } from '../format.js';
import { useAction, useLoad } from '../hooks.js';
import { Notice, Problem, Section, useTitle } from '../ui.js';

const NOTICES: Record<string, string> = {
  added: 'The login was added. You can use it from now on.',
  known: 'That login was already yours. Nothing changed.',
  confirmed: 'You signed in again. Now choose “Add a login” once more.',
};

export function AccountPage({ outcome }: { outcome: string | null }) {
  useTitle('Account');
  const { data: account, error, reload } = useLoad(api.account, []);
  const { busy, error: actionError, run } = useAction();
  const notice = outcome && NOTICES[outcome];
  if (!account) return <main>{error && <Problem text={error} />}</main>;

  const add = (provider: string) => run(async () => location.assign((await api.addLogin(provider)).location));
  const remove = (login: OwnAccount['logins'][number]) => {
    const isCurrent = login.id === account.currentLogin;
    const consequence = isCurrent ? 'You will be signed out here.' : 'It will be signed out everywhere.';
    if (!confirm(`Remove ${login.email} from your account? ${consequence}`)) return;
    void run(async () => {
      await api.removeLogin(login.id);
      if (isCurrent) location.assign('/');
      else await reload();
    });
  };
  const signOut = () =>
    run(async () => {
      await api.signOut();
      location.assign('/');
    });

  return (
    <main>
      <h1>{account.name}</h1>
      {notice && <Notice tone="good">{notice}</Notice>}
      <Problem text={actionError} />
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
      <button type="button" class="wide" disabled={busy} onClick={signOut}>
        Sign out
      </button>
    </main>
  );
}
