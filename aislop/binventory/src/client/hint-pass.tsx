import { useEffect, useState } from 'preact/hooks';
import { HINT_LENGTH, type Hint, type HintInput } from '../shared/hints.js';
import type { Thing } from '../shared/types.js';
import { api } from './api.js';
import { ThingPicker } from './finder.js';
import { forgetHint, putHint, retryHints, useHintQueue, type HintDraft } from './hint-queue.js';
import { Attribution } from './hints.js';
import { messageOf, useAction, useLoad } from './hooks.js';
import { Icon } from './icons.js';
import { navigate } from './router.js';
import { requestHintCamera } from './scanning/camera-switch.js';
import { isPlace, Name, Notice, PendingPage, Problem, Tag, useTitle, Whereabouts } from './ui.js';

export function scanForHints() {
  requestHintCamera();
  navigate('/scan/hints', { replace: location.pathname.startsWith('/hint/') });
}

export function HintScanner() {
  useTitle('Scan for a hint');
  return (
    <main>
      <h1>Scan for a hint</h1>
      <p>Scan a place to leave a photo or note. Nothing gets counted.</p>
      <ThingPicker
        camera
        label="Code or name of the place"
        check={(thing) => isPlace(thing) ? null : { text: 'Choose a bin, shelf or location.' }}
        onPick={(thing) => navigate(`/hint/${thing.code}`, { replace: true })}
      />
      <a class="button hint-scan" href="/scan">Done</a>
    </main>
  );
}

export function HintStatus({ path }: { path: string }) {
  const { drafts } = useHintQueue();
  if (path.startsWith('/hint') || !drafts.length) return null;
  const unsent = drafts.filter((draft) => draft.status !== 'draft').length;
  return (
    <div role="status">
      <a href="/hints" class="corner-warn">
        {unsent ? `${unsent} ${unsent === 1 ? 'hint' : 'hints'} to send` : `Unfinished ${drafts.length === 1 ? 'hint' : 'hints'}`}
      </a>
    </div>
  );
}

export function HintOutbox() {
  useTitle('Unsent hints');
  const { drafts, ready, error } = useHintQueue();
  const action = useAction();
  return (
    <main>
      <h1>Hints on this device</h1>
      <Problem text={error ?? action.error} />
      {ready && !drafts.length && <p>No hints waiting.</p>}
      {drafts.some(({ status }) => status === 'pending') && (
        <>
          <p>Saved hints send automatically when you’re back online.</p>
          <button type="button" onClick={retryHints}>Try again</button>
        </>
      )}
      <ul class="hint-outbox">
        {drafts.map(({ thing, code, name, status, input, photo, error }) => (
          <li key={thing}>
            <b><Name of={{ name, code }} /></b>
            <p>{input.remove ? 'Remove hint' : input.empty ? 'Saw it empty' : input.note} {photo && '· Photo'}</p>
            <small>{error ?? (status === 'draft' ? 'Draft · not sent' : 'Waiting to send')}</small>
            {status !== 'pending' && (
              <div class="hint-tools">
                <a class="button" href={`/hint/${code}`}>Resume</a>
                <button type="button" class="link" disabled={action.busy} onClick={() => action.run(() => forgetHint(thing))}>Discard</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </main>
  );
}

export function HintPage({ code, offline }: { code: string; offline: boolean }) {
  const { data, error } = useLoad(() => api.detail(code), [code]);
  const queue = useHintQueue();
  useTitle(data ? `Hint · ${data.thing.name}` : 'Contents hint');
  if (!data || !queue.ready) return <PendingPage error={error ?? queue.error} />;
  const draft = queue.drafts.find(({ thing }) => thing === data.thing.id);
  if (!isPlace(data.thing) || data.hint === undefined) return <main><p>Hints are only available for places.</p></main>;
  return (
    <main class="hint-page">
      <Whereabouts thing={data.thing} links />
      <div class="hint-head">
        <h1><a href={`/${data.thing.code}`}>{data.thing.name}</a></h1>
        <Tag code={data.thing.code} />
      </div>
      {draft?.status === 'pending'
        ? <a href="/hints">Waiting to send</a>
        : <Editor thing={data.thing} hint={data.hint} draft={draft} offline={offline} />}
    </main>
  );
}

function usePreview(photo: File | undefined) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!photo) return setUrl(undefined);
    const src = URL.createObjectURL(photo);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [photo]);
  return url;
}

function Editor({ thing, hint, draft, offline }: { thing: Thing; hint: Hint | null; draft: HintDraft | undefined; offline: boolean }) {
  const { busy, error, run } = useAction();
  const [storageError, setStorageError] = useState<string>();
  const [current, setCurrent] = useState<HintDraft>(() => draft ?? {
    thing: thing.id, code: thing.code, name: thing.name, requestId: crypto.randomUUID(), status: 'draft',
    input: {
      base: hint?.revision ?? null, at: Date.now(), note: hint?.note ?? '',
      keepPhoto: Boolean(hint?.photo), empty: false, remove: false,
    },
  });
  const { input, photo } = current;
  const conflict = input.base !== (hint?.revision ?? null);
  const kept = input.keepPhoto && !conflict ? hint?.photo : null;
  const preview = usePreview(photo);
  const src = preview ?? (kept ? `/files/${kept.id}` : undefined);
  const change = (patch: Partial<HintInput>, file: File | null = photo ?? null) => {
    const next: HintDraft = {
      thing: thing.id, code: thing.code, name: thing.name, status: 'draft', requestId: crypto.randomUUID(),
      input: { ...input, at: photo && file === photo ? input.at : Date.now(), empty: false, remove: false, ...patch },
      ...(file && { photo: file }),
    };
    setCurrent(next);
    void putHint(next).then(() => setStorageError(undefined), (reason: unknown) => setStorageError(messageOf(reason)));
  };
  const toPlace = () => navigate(`/${thing.code}`, { replace: true });
  const save = (scan: boolean) => run(async () => {
    await putHint({
      ...current, requestId: crypto.randomUUID(), status: 'pending',
      input: { ...input, base: hint?.revision ?? null, keepPhoto: Boolean(kept), note: input.note.trim() },
    });
    if (scan) scanForHints();
    else if (!offline) toPlace();
    else navigate('/hints', { replace: true });
  });
  const valid = Boolean(input.note.trim() || input.empty || input.remove || photo || kept);
  return (
    <>
      {hint && !photo && <Attribution hint={hint} />}
      {conflict && (
        <Notice tone="warn">
          The hint changed while you were away. {hint && <a href={`/${thing.code}`}>See the current hint</a>}
          <p>Saving replaces it with what’s below.</p>
        </Notice>
      )}
      <Problem text={storageError ?? error ?? current.error} />
      <div class="hint-capture">
        {src && <img src={src} alt="Contents preview" />}
        <label class="button">
          <Icon name="camera" />
          {src ? 'Retake' : 'Take a photo'}
          <input
            type="file" accept="image/*" capture="environment" disabled={busy}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) change({ keepPhoto: false, note: input.note === hint?.note ? '' : input.note }, file);
              event.currentTarget.value = '';
            }}
          />
        </label>
        {src && (
          <button type="button" aria-label="Clear photo" disabled={busy} onClick={() => change({ keepPhoto: false }, null)}>
            <Icon name="close" />
          </button>
        )}
      </div>
      <div class="hint-head">
        <h2><label for="hint-note">What’s in here?</label></h2>
        {!photo && ((!draft && hint) || (!kept && !input.note)) && (
          <button type="button" class="link" aria-pressed={input.empty} disabled={busy} onClick={() => change({ empty: !input.empty, keepPhoto: false, note: '' }, null)}>
            {input.empty && <Icon name="check" />} Saw it empty
          </button>
        )}
      </div>
      <textarea
        id="hint-note" rows={2} maxLength={HINT_LENGTH} value={input.note} disabled={busy}
        placeholder={input.empty ? 'It was empty' : 'VGA cables, red trackball…'}
        onInput={(event) => change({ note: event.currentTarget.value })}
      />
      <small>Searchable hint. No items added or counted.</small>
      <div class="hint-save">
        <button type="button" class="primary" disabled={busy || !valid} onClick={() => save(true)}>
          <Icon name="scan" /> Save &amp; scan next
        </button>
        <button type="button" disabled={busy || !valid} onClick={() => save(false)}>{input.remove ? 'Remove hint' : 'Save'}</button>
      </div>
      {draft && (
        <button type="button" class="link" disabled={busy} onClick={() => run(async () => {
          await forgetHint(thing.id);
          toPlace();
        })}>Discard draft</button>
      )}
    </>
  );
}
