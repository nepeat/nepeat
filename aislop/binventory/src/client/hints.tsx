import { useEffect, useState } from 'preact/hooks';
import type { Hint } from '../shared/hints.js';
import { privateSearch } from '../shared/pairing.js';
import type { Thing } from '../shared/types.js';
import { SEARCH_AFTER } from './finder.js';
import { putHint, useHintQueue } from './hint-queue.js';
import { useAction } from './hooks.js';
import { Icon } from './icons.js';
import { usePaged } from './pages.js';
import { queries } from './server.js';
import { AddDialog } from './pages/edit.js';
import { FileList } from './pictures.js';
import { Name, Problem, Whereabouts } from './ui.js';
import { useMayWrite } from './rights.js';

export const hintHead = 'my-1 flex items-center justify-between gap-2 [&>.button]:shrink-0';
export const hintTools = 'flex flex-wrap items-center gap-x-4';
const files = '[&>.files]:m-0 [&>.files]:block [&>.files]:flex-[0_0_min(36%,11rem)] [&>.files_img]:aspect-[4/3]';
const calendar = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export function Attribution({ hint }: { hint: Hint }) {
  const { photo } = hint;
  return (
    <small class="hint-by block">
      {photo && <>Seen in a photo on {calendar.format(photo.at)} by {photo.actor}</>}
      {(!photo || (hint.note && (hint.at !== photo.at || hint.actor !== photo.actor))) && (
        <span class="block">{hint.empty ? 'Looked on' : 'Noted on'} {calendar.format(hint.at)} by {hint.actor}</span>
      )}
      {hint.changed && <strong class="block text-warn">Contents have changed since.</strong>}
    </small>
  );
}

function Observation({ hint, search = false }: { hint: Hint; search?: boolean }) {
  const { photo } = hint;
  return (
    <div class={`my-2 flex items-center gap-3 ${files}`}>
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
        {hint.empty ? <b>Looked inside · It was empty</b> : hint.note && <p class="mt-0 mb-1 whitespace-pre-line">{hint.note}</p>}
        <Attribution hint={hint} />
      </div>
    </div>
  );
}

export function useHintSearch(query: string) {
  const text = privateSearch(query) ? '' : query.trim();
  const [wanted, setWanted] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setWanted(text), SEARCH_AFTER);
    return () => clearTimeout(timer);
  }, [text]);
  const { rows, more, error } = usePaged(`hints:${wanted}`, queries.hints(wanted));
  return { hits: wanted === text ? rows : undefined, more, unavailable: Boolean(error && wanted === text) };
}

export function HintResults({ hits, query, unavailable, more }: ReturnType<typeof useHintSearch> & { query: string }) {
  const problem = unavailable && <p><small>Could not check photos and notes for “{query.trim()}”.</small></p>;
  if (!hits?.length) return problem;
  return (
    <section class="hint-results wrap-anywhere">
      <h2>Hints from photos and notes</h2>
      <ul>
        {hits.map(({ thing, hint }) => (
          <li key={thing.id} class="border-b border-line py-3">
            <a class="hint-path block no-underline" href={`/${thing.code}?q=${encodeURIComponent(query.trim())}`}>
              <b class="underline"><Name of={thing} /></b>
              <Whereabouts thing={thing} searchResult />
            </a>
            <Observation hint={hint} search />
          </li>
        ))}
      </ul>
      {problem}
      {more}
    </section>
  );
}

export function PlaceHint({ thing, hint }: { thing: Thing; hint: Hint | null }) {
  const { drafts, ready } = useHintQueue();
  const draft = drafts.find((item) => item.thing === thing.id);
  const { busy, run, error } = useAction();
  const [adding, setAdding] = useState(false);
  const writes = useMayWrite();
  const action = writes && (draft?.status === 'pending' ? <a href="/hints">Waiting to send</a> : (
    <a class="button" href={`/hint/${thing.code}`}>
      <Icon name="camera" />
      {draft ? 'Resume hint' : hint ? 'Edit hint' : 'Photo of contents'}
    </a>
  ));
  if (!hint) return action || null;
  const remove = (part: 'photo' | 'note' | 'both') => run(async () => {
    await putHint({
      thing: thing.id, code: thing.code, name: thing.name, requestId: crypto.randomUUID(), status: 'pending',
      input: {
        base: hint.revision, at: Date.now(), empty: false, remove: part === 'both',
        note: part === 'photo' ? hint.note : '', keepPhoto: part === 'note',
      },
    });
  });
  return (
    <div class="place-hint mt-4 border-y border-line py-2 wrap-anywhere">
      <div class={hintHead}>
        <h2>Contents hint</h2>
        {action}
      </div>
      <Observation hint={hint} />
      {writes && <div class={hintTools}>
        {hint.note && !thing.loan && <button type="button" class="link min-h-touch" onClick={() => setAdding(true)}>Add an item here</button>}
        {ready && !draft && (
          <>
            {hint.photo && hint.note && (
              <>
                <button type="button" class="link min-h-touch" disabled={busy} onClick={() => remove('photo')}>Remove photo</button>
                <button type="button" class="link min-h-touch" disabled={busy} onClick={() => remove('note')}>Remove note</button>
              </>
            )}
            <button type="button" class="link min-h-touch" disabled={busy} onClick={() => remove('both')}>Remove hint</button>
          </>
        )}
      </div>}
      <Problem text={error} />
      {adding && <AddDialog into={thing} words={hint.note} offer="asset" onAdded={() => setAdding(false)} onClose={() => setAdding(false)} />}
    </div>
  );
}
