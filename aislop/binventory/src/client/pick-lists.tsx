import { useState } from 'preact/hooks';
import type { PickList, PickSummary } from '../shared/picks.js';
import { rememberPickList } from './add-to-picks.js';
import { api } from './api.js';
import { ask, Dialog } from './dialog.js';
import { ago } from './format.js';
import { useAction } from './hooks.js';
import { queries, useServer } from './server.js';
import { Icon } from './icons.js';
import { navigate } from './router.js';
import { Field, Problem, Section, useTitle } from './ui.js';

export function OpenPicks() {
  const { data } = useServer(queries.pickLists);
  const open = data?.filter((list) => list.closedAt === null);
  if (!open?.length) return null;
  const first = open[0]!;
  const single = open.length === 1;
  const remaining = open.reduce((sum, list) => sum + list.total - list.gathered, 0);
  return (
    <a href={single ? `/picks/${first.id}` : '/picks'}>
      <Icon name="picks" />
      <span>
        <b>{single ? first.name : `${open.length} pick lists`}</b>
        <span>{remaining ? `${remaining} to gather` : first.total ? 'Ready to finish' : 'Open pick list'}</span>
      </span>
      <Icon name="chevron" />
    </a>
  );
}

export function ListDialog({ list: current, close }: { list?: PickList; close: () => void }) {
  const [list] = useState(current);
  const [name, setName] = useState(list?.name ?? '');
  const [key] = useState(() => crypto.randomUUID());
  const { busy, run, error } = useAction();
  const canClose = list && !list.entries.some((entry) => entry.gathered);
  return (
    <Dialog title={list ? 'Edit list' : 'New pick list'} onClose={close}>
      {(cancel, finish) => (
        <form onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            if (list) {
              await api.changePick(list.id, { kind: 'rename', name, revision: list.revision }, key);
              finish();
            } else {
              const { id } = await api.addPicks({ name }, [], key);
              rememberPickList(id);
              finish();
              navigate(`/picks/${id}`);
            }
          });
        }}>
          <Field label="List name">
            <input required maxLength={100} value={name} placeholder="Bring upstairs" onInput={(event) => setName(event.currentTarget.value)} />
          </Field>
          {canClose && (
            <button type="button" class="link" disabled={busy} onClick={() => void run(async () => {
              if (!await ask({ question: `Close ${list.name}?`, note: 'Nothing in inventory will change.', yes: 'Close list' })) return;
              await api.changePick(list.id, { kind: 'close', revision: list.revision }, crypto.randomUUID());
              finish();
            })}>Close list</button>
          )}
          <Problem text={error} />
          <div class="buttons sticky">
            <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
            <button class="primary" disabled={!name.trim() || busy}>{list ? 'Save name' : 'Create list'}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function Lists({ lists }: { lists: PickSummary[] }) {
  return (
    <ul class="lists">
      {lists.map(({ id, name, total, gathered, closedAt }) => (
        <li key={id}>
          <a class="items-center gap-2!" href={`/picks/${id}`}>
            <b class="min-w-0 flex-1!">{name}</b>
            <small>{closedAt ? ago(closedAt) : `${gathered} of ${total} gathered`}</small>
            <Icon name="chevron" />
          </a>
        </li>
      ))}
    </ul>
  );
}

export function PickListsPage() {
  useTitle('Pick lists');
  const { data, error } = useServer(queries.pickLists);
  const [creating, setCreating] = useState(false);
  const open = data?.filter((list) => list.closedAt === null);
  const closed = data?.filter((list) => list.closedAt !== null);
  return (
    <main class="wrap-anywhere">
      <div class="section-head">
        <h1>Pick lists</h1>
        <button class="primary" onClick={() => setCreating(true)}><Icon name="add" /> New list</button>
      </div>
      <Problem text={error} />
      {open?.length === 0 && <p>Start a list for everyone in this space. Add things here, from Find or from an item’s page.</p>}
      {!!open?.length && <Section title="Open"><Lists lists={open} /></Section>}
      {!!closed?.length && <Section title="Closed in the last 30 days"><Lists lists={closed} /></Section>}
      {creating && <ListDialog close={() => setCreating(false)} />}
    </main>
  );
}
