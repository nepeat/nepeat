import { useRedaction } from './cover.js';
import { useMutation } from '@aislop/frontend/query';
import { api } from './api.js';
import { messageOf } from './hooks.js';
import { long } from './rules.js';
import { client, queries, useServer } from './server.js';
import { Dialog, ErrorMessage } from './ui.js';

const day = (time: string) => long(new Date(Date.parse(time) - new Date(time).getTimezoneOffset() * 60_000).toISOString().slice(0, 10));

export function Connections({ close }: { close: () => void }) {
  const { hide } = useRedaction();
  const list = useServer(queries.connections);
  const end = useMutation({ mutationFn: api.disconnect, onSettled: list.retry }, client);
  return <Dialog title="Connections" close={close}>
    {end.error && <p role="alert">{hide(messageOf(end.error))}</p>}
    {!list.data ? list.error ? <ErrorMessage error={list.error} retry={list.retry} /> : <p role="status">Loading…</p> :
      list.data.length ? <ul class="rows">{list.data.map(one => <li key={one.id} class="row pr-0">
        <span class="row-main"><span class="row-title">{hide(one.name)}</span><small>Used {day(one.used)}</small></span>
        <button class="on-surface min-h-touch min-w-touch" disabled={end.isPending} aria-label={`End ${hide(one.name, true)}`} onClick={() => end.mutate(one.id)}>End</button>
      </li>)}</ul> : <p>None</p>}
  </Dialog>;
}
