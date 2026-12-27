import { useEffect, useState } from 'preact/hooks';
import type { Hint, HintMatch } from '../shared/hints.js';
import type { Thing } from '../shared/types.js';
import { api } from './api.js';
import { SEARCH_AFTER } from './finder.js';
import { putHint, useHintQueue } from './hint-queue.js';
import { useAction, useLive } from './hooks.js';
import { Icon } from './icons.js';
import { AddDialog } from './pages/edit.js';
import { FileList } from './pictures.js';
import { Name, Problem, Whereabouts } from './ui.js';
import './hints.css';

const calendar = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export function Attribution({ hint }: { hint: Hint }) {
  const { photo } = hint;
  return (
    <small class="hint-by">
      {photo && <>Seen in a photo on {calendar.format(photo.at)} by {photo.actor}</>}
      {(!photo || (hint.note && (hint.at !== photo.at || hint.actor !== photo.actor))) && (
        <span>{hint.empty ? 'Looked on' : 'Noted on'} {calendar.format(hint.at)} by {hint.actor}</span>
      )}
      {hint.changed && <strong>Contents have changed since.</strong>}
    </small>
  );
}

function Observation({ hint, search = false }: { hint: Hint; search?: boolean }) {
  const { photo } = hint;
  return (
    <div class="observation">
      {photo && (
        <FileList files={[{
          ...photo,
          id: search ? `search-${photo.id}` : photo.id,
          name: 'Photo of contents',
          address: `/files/${photo.id}`,
          caption: '',
        }]} />
      )}
      <div>
        {hint.empty ? <b>Looked inside · It was empty</b> : hint.note && <p>{hint.note}</p>}
        <Attribution hint={hint} />
      </div>
    </div>
  );
}

export function useHintSearch(query: string) {
  const text = query.trim();
  const [wanted, setWanted] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setWanted(text), SEARCH_AFTER);
    return () => clearTimeout(timer);
  }, [text]);
  const { data, error } = useLive(async () => ({ wanted, hits: wanted ? await api.hints(wanted) : [] }), [wanted]);
  return { hits: data?.wanted === text ? data.hits : undefined, unavailable: Boolean(error && wanted === text) };
}

export function HintResults({ hits, query, unavailable }: { hits: HintMatch[] | undefined; query: string; unavailable: boolean }) {
  if (unavailable) return <p><small>Could not check photos and notes for “{query.trim()}”.</small></p>;
  if (!hits?.length) return null;
  return (
    <section class="hint-results">
      <h2>Hints from photos and notes</h2>
      <ul>
        {hits.map(({ thing, hint }) => (
          <li key={thing.id}>
            <a class="hint-path" href={`/${thing.code}?q=${encodeURIComponent(query.trim())}`}>
              <b><Name of={thing} /></b>
              <Whereabouts thing={thing} />
            </a>
            <Observation hint={hint} search />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function PlaceHint({ thing, hint }: { thing: Thing; hint: Hint | null }) {
  const { drafts, ready } = useHintQueue();
  const draft = drafts.find((item) => item.thing === thing.id);
  const { busy, run, error } = useAction();
  const [adding, setAdding] = useState(false);
  const address = `/hint/${thing.code}`;
  const remove = (part: 'photo' | 'note' | 'both') => run(async () => {
    if (!hint) return;
    await putHint({
      thing: thing.id, code: thing.code, name: thing.name, requestId: crypto.randomUUID(), status: 'pending',
      input: {
        base: hint.revision, at: Date.now(), empty: false, remove: part === 'both',
        note: part === 'photo' ? hint.note : '', keepPhoto: part === 'note',
      },
    });
  });
  return (
    <div class="place-hint">
      <div class="hint-head">
        {hint ? <h2>Contents hint</h2> : <small>No hint yet</small>}
        {draft?.status === 'pending' ? <a href="/hints">Waiting to send</a> : (
          <a class="button" href={address}>
            <Icon name="camera" />
            {draft ? 'Resume hint' : hint ? 'Edit hint' : 'Photo or note'}
          </a>
        )}
      </div>
      {hint && (
        <>
          <Observation hint={hint} />
          <div class="hint-tools">
            {hint.note && <button type="button" class="link" onClick={() => setAdding(true)}>Add an item here</button>}
            {ready && !draft && (
              <>
                {hint.photo && hint.note && (
                  <>
                    <button type="button" class="link" disabled={busy} onClick={() => remove('photo')}>Remove photo</button>
                    <button type="button" class="link" disabled={busy} onClick={() => remove('note')}>Remove note</button>
                  </>
                )}
                <button type="button" class="link" disabled={busy} onClick={() => remove('both')}>Remove hint</button>
              </>
            )}
          </div>
          <Problem text={error} />
          {adding && <AddDialog into={thing} words={hint.note} offer="asset" onAdded={() => setAdding(false)} onClose={() => setAdding(false)} />}
        </>
      )}
    </div>
  );
}
