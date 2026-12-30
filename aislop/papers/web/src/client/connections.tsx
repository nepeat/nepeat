import { useRedaction } from './cover.js';
import { useState } from 'preact/hooks';
import { api } from './api.js';
import { messageOf, useLoad } from './hooks.js';
import { long } from './rules.js';
import { Dialog, ErrorMessage } from './ui.js';

const day = (time: string) => long(new Date(Date.parse(time) - new Date(time).getTimezoneOffset() * 60_000).toISOString().slice(0, 10));

export function Connections({ close }: { close: () => void }) {
  const { hide } = useRedaction();
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const list = useLoad('all', version, api.connections);
  async function end(id: string) {
    setBusy(true);
    setError(undefined);
    try {
      await api.disconnect(id);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
      setVersion(n => n + 1);
    }
  }
  return <Dialog title="Connections" close={close}>
    {error && <p role="alert">{hide(error)}</p>}
    {!list?.data ? list?.error ? <ErrorMessage error={list.error} retry={() => setVersion(n => n + 1)} /> : <p role="status">Loading…</p> :
      list.data.length ? <ul class="rows">{list.data.map(one => <li key={one.id} class="row">
        <span class="row-main"><span class="row-title">{hide(one.name)}</span><small>Used {day(one.used)}</small></span>
        <button class="min-h-touch min-w-touch" disabled={busy} aria-label={`End ${hide(one.name, true)}`} onClick={() => void end(one.id)}>End</button>
      </li>)}</ul> : <p>None</p>}
  </Dialog>;
}
