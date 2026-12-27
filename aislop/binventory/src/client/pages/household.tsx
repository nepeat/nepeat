import { useState } from 'preact/hooks';
import type { NewInvite } from '../../shared/types.js';
import { api } from '../api.js';
import { ask } from '../dialog.js';
import { useAction, useLive } from '../hooks.js';
import { Problem, Section } from '../ui.js';
import './household.css';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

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
      {data && !data.codes.length && <p>No invalid codes yet.</p>}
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

export function HouseholdSection() {
  const { data, error } = useLive(api.household, []);
  const { busy, error: problem, run } = useAction();
  const [created, setCreated] = useState<NewInvite[]>([]);
  const [showCodes, setShowCodes] = useState(false);
  const remove = async (id: number, name: string) => {
    if (await ask({
      question: `Remove ${name} from the household?`,
      note: 'They will be signed out everywhere. Their changes will stay in History.',
      yes: 'Remove',
    })) void run(() => api.removePerson(id));
  };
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
    <Section title="Household" action={<button type="button" class="primary" disabled={busy} onClick={make}>Create invite</button>}>
      <small>One person per invite, valid for 7 days. They can see and edit everything, including factory logins.</small>
      <Problem text={error || problem} />
      {!!data?.invites.length && (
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
      <ul class="logins">
        {data?.people.map(({ id, name, admin, emails }) => (
          <li key={id}>
            <div><b>{name}</b>{admin ? ' · Admin' : ''}<small>{emails.join(', ')}</small></div>
            {!admin && <button type="button" disabled={busy} onClick={() => remove(id, name)}>Remove</button>}
          </li>
        ))}
      </ul>
      <button type="button" class="link" aria-expanded={showCodes} onClick={() => setShowCodes(!showCodes)}>
        {showCodes ? 'Hide invalid codes' : 'Invalid invite codes'}
      </button>
      {showCodes && <InvalidEntries />}
    </Section>
  );
}
