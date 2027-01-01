import { Actions } from '@aislop/frontend/parts';
import { useState } from 'preact/hooks';
import type { Paper } from '../shared/types.js';
import { api, WhichHousehold } from './api.js';
import { messageOf } from './hooks.js';
import { Icon } from './icons.js';
import { isReceipt } from './rules.js';
import { client, queries, useServer } from './server.js';
import { Dialog } from './ui.js';

const SAID = { none: '', waiting: 'Sent to inventory', paired: 'Paired in inventory', dismissed: 'Dismissed in inventory' };

/** Sends a bill or a receipt to inventory, and says what became of it there. */
export function Inventory({ doc, busy }: { doc: Paper; busy: boolean }) {
  return isReceipt(doc) && doc.amount?.[3] !== '-' ? <Sending key={doc.id} doc={doc} busy={busy} /> : null;
}

function Sending({ doc: { id }, busy }: { doc: Paper; busy: boolean }) {
  const query = queries.inventory(id);
  // When it cannot be asked, the button says why once it is pressed.
  const { data } = useServer(query);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [households, setHouseholds] = useState<WhichHousehold['households']>();
  async function send(household?: number) {
    setHouseholds(undefined);
    setError(undefined);
    setSending(true);
    try {
      const sent = await api.sendToInventory(id, household);
      await client.cancelQueries(query);
      client.setQueryData(query.queryKey, sent);
    } catch (err) {
      if (err instanceof WhichHousehold) setHouseholds(err.households);
      else setError(messageOf(err));
    } finally {
      setSending(false);
    }
  }
  const state = data?.state ?? 'none';
  const again = state !== 'none';
  return <div class="my-3 grid gap-2">
    <Actions>
      {again && <b class="font-condensed" role="status">{SAID[state]}</b>}
      {data?.url && <a class="button" href={data.url} target="_blank" rel="noreferrer">{data.order ? `Order ${data.order}` : 'Open'}</a>}
      {state !== 'paired' && <button disabled={sending || busy} onClick={() => void send()}>
        <Icon name="send" />{sending ? 'Sending…' : again ? 'Send again' : 'Send to inventory'}
      </button>}
    </Actions>
    {error && <span class="text-bad" role="alert">{error}</span>}
    {households && <Dialog title="Which household?" close={() => setHouseholds(undefined)}>
      <div class="grid gap-2">{households.map(home => <button key={home.id} onClick={() => void send(home.id)}>{home.name}</button>)}</div>
    </Dialog>}
  </div>;
}
