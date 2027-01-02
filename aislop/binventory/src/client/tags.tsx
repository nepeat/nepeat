import { createPortal } from 'preact';
import { useId, useState } from 'preact/hooks';
import { householdTagName } from '../shared/names.js';
import type { HouseholdTag } from '../shared/types.js';
import { api } from './api.js';
import { ask, Dialog, useContent } from './dialog.js';
import { FilterField } from './filter-field.js';
import { useSearch } from './finder.js';
import { useAction, useDraft, useRepeatedSave } from './hooks.js';
import { followTop, navigate, searchLink } from './router.js';
import { queries, useServer } from './server.js';
import { Field, Problem, ThingList, useTitle } from './ui.js';
import { ForWriters } from './rights.js';

const keyOf = (name: string) => householdTagName(name).toLowerCase();
const tagLink = (name: string, query = '') => `${searchLink(query, '/tags')}${query ? '&' : '?'}tag=${encodeURIComponent(name)}`;

export function tagPatch(before: string[] = [], after: string[]) {
  const difference = (from: string[], other: string[]) => {
    const seen = new Set(other.map(keyOf));
    return from.filter((name) => !seen.has(keyOf(name)));
  };
  const addTags = difference(after, before);
  const removeTags = difference(before, after);
  return { ...(addTags.length && { addTags }), ...(removeTags.length && { removeTags }) };
}

function AddTag({ tags, choose, close }: { tags: string[]; choose: (name: string) => void; close: () => void }) {
  const { data = [], error } = useServer(queries.tags);
  const [text, setText] = useState('');
  const [active, setActive] = useState(-1);
  const list = useId();
  useContent({ isUnsaved: false, isSending: false });
  const wanted = keyOf(text);
  const assigned = new Set(tags.map(keyOf));
  const matches = data.filter(({ name }) => !assigned.has(keyOf(name)) && keyOf(name).includes(wanted));
  const exact = matches.find(({ name }) => keyOf(name) === wanted);
  const choices = matches.slice(0, 8);
  const duplicate = assigned.has(wanted);
  const picked = choices[active] ?? exact;
  const name = picked?.name ?? householdTagName(text);
  return (
    <form class="mt-4" onSubmit={(event) => {
      event.preventDefault();
      if (name && !assigned.has(keyOf(name))) choose(name);
    }}>
      <input type="text" role="combobox" aria-label="Tag name" placeholder="Tag name" autoComplete="off" maxLength={80}
        aria-expanded={!!choices.length} aria-autocomplete="list" aria-controls={list}
        aria-activedescendant={choices[active] ? `${list}-${active}` : undefined}
        value={text} onInput={(event) => { setText(event.currentTarget.value); setActive(-1); }}
        onKeyDown={(event) => {
          if (!choices.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
          event.preventDefault();
          setActive(event.key === 'ArrowDown' ? (active + 1) % choices.length : active <= 0 ? choices.length - 1 : active - 1);
        }} />
      {duplicate && <small role="status">Already added</small>}
      <div id={list} role="listbox" aria-label="Matching tags" class="mt-3 flex flex-wrap gap-2 empty:hidden">
        {choices.map((tag, index) => (
          <button key={tag.id} id={`${list}-${index}`} type="button" role="option" aria-selected={active === index}
            class={`max-w-full rounded-full px-4 wrap-anywhere ${active === index ? 'primary' : ''}`}
            tabIndex={-1} onClick={() => choose(tag.name)}>{tag.name}</button>
        ))}
      </div>
      <Problem text={error} />
      <div class="buttons sticky">
        <button type="button" onClick={close}>Cancel</button>
        <button type="submit" class="primary" disabled={!name || assigned.has(keyOf(name))}>{picked ? 'Add tag' : 'Create tag'}</button>
      </div>
    </form>
  );
}

interface PickerProps {
  tags?: string[] | undefined;
  links?: boolean;
  busy?: boolean;
  change: ((tags: string[]) => void) | undefined;
}

export function TagPicker({ tags = [], links, busy, change }: PickerProps) {
  const [open, setOpen] = useState(false);
  if (!change && !tags.length) return null;
  const label = 'flex min-h-10 min-w-0 items-center rounded-l-full px-3 py-1 wrap-anywhere no-underline';
  return (
    <span role="group" aria-label="Tags" class={`flex min-w-0 flex-wrap items-center gap-[0.375rem] font-condensed font-semibold ${links && !tags.length ? 'ml-auto' : 'my-2'}`}>
      {tags.map((name) => (
        <span key={name} class="inline-flex max-w-full rounded-full border border-line bg-surface">
          {links ? <a class={`${label} hover:underline`} href={tagLink(name)}>{name}</a> : <span class={label}>{name}</span>}
          {change && <button type="button" class="min-h-10 w-10 flex-none rounded-r-full rounded-l-none border-l border-line bg-transparent p-0 text-xl text-quiet hover:bg-fill"
            disabled={busy} aria-label={`Remove tag ${name}`} onClick={() => change(tags.filter((tag) => tag !== name))}>×</button>}
        </span>
      ))}
      {change && <button type="button" class="min-h-10 rounded-full border border-dashed border-quiet bg-transparent px-3 hover:bg-fill"
        aria-haspopup="dialog" disabled={busy || (!links && tags.length >= 100)} onClick={() => setOpen(true)}>{links ? 'Add tag' : 'Choose tag'}</button>}
      {change && open && createPortal(
        <Dialog title="Add tag" onClose={() => setOpen(false)}>
          {(close, finish) => <AddTag tags={tags} close={close} choose={(name) => {
            change([...tags, name]);
            finish();
          }} />}
        </Dialog>,
        document.body,
      )}
    </span>
  );
}

function RenameTag({ tag, close, finish }: { tag: HouseholdTag; close: () => void; finish: () => void }) {
  const [text, setText] = useDraft('rename tag', tag.name);
  const { busy, error, run } = useAction();
  const save = useRepeatedSave('rename-tag');
  const [closed] = useState(followTop);
  const rename = householdTagName(text);
  useContent({ isUnsaved: tag.name !== rename, isSending: busy });
  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      void run(async () => {
        await save((key) => api.changeTag(tag, { rename }, key));
        finish();
        await closed();
        navigate(tagLink(rename), { replace: true });
      });
    }}>
      <Field label="New name">
        <input value={text} maxLength={80} autoComplete="off" onInput={(event) => setText(event.currentTarget.value)} />
      </Field>
      <Problem text={error} />
      <div class="buttons sticky">
        <button type="button" disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" class="primary" disabled={busy || !rename || rename === tag.name}>Rename in this space</button>
      </div>
    </form>
  );
}

function Tagged({ tag, query }: { tag: HouseholdTag; query: string }) {
  const [editing, setEditing] = useDraft('editing tag', false);
  const { busy, error, run } = useAction();
  const save = useRepeatedSave('delete-tag');
  const { name, count } = tag;
  const { results, more, error: failed } = useSearch(query, { remember: true, tag: name });
  const remove = async () => {
    if (!(await ask({
      question: `Delete “${name}” from this space?`,
      note: count ? `The tag will be removed from ${count === 1 ? 'one entry' : `all ${count} entries`}.` : undefined,
      yes: 'Delete tag',
    }))) return;
    void run(async () => {
      await save((key) => api.changeTag(tag, { remove: true }, key));
      navigate('/tags', { replace: true });
    });
  };
  return (
    <>
      <div class="section-head mb-3 items-center!">
        <h1 class="min-w-0 wrap-anywhere">{name}</h1>
        <ForWriters><div class="flex shrink-0 gap-2">
          <button type="button" disabled={busy} onClick={() => setEditing(true)}>Rename</button>
          <button type="button" disabled={busy} onClick={remove}>Delete</button>
        </div></ForWriters>
      </div>
      <Problem text={error ?? failed} />
      {(count > 0 || query) && <div class="[&>.place-filter]:max-w-none">
        <FilterField label="Filter tagged items" placeholder="Filter by name or code" value={query}
          onChange={(text) => navigate(tagLink(name, text), { replace: true })} />
      </div>}
      {results && (results.length ? <ThingList things={results} query={query} searchResult canTake /> :
        <p class="empty">{query.trim() ? `Nothing matches “${query.trim()}”.` : 'Unused tag'}</p>)}
      {more}
      {editing && <Dialog title={`Rename “${name}”`} onClose={() => setEditing(false)}>
        {(close, finish) => <RenameTag tag={tag} close={close} finish={finish} />}
      </Dialog>}
    </>
  );
}

export function TagsPage({ tag, query }: { tag: string | null; query: string }) {
  const { data, error } = useServer(queries.tags);
  const selected = tag && data?.find(({ name }) => keyOf(name) === keyOf(tag));
  useTitle(selected ? selected.name : 'Tags');
  const matches = data?.filter(({ name }) => keyOf(name).includes(keyOf(query)));
  return (
    <main>
      <Problem text={error} />
      {tag ? <>
        <a class="button link" href="/tags">All tags</a>
        {selected ? <Tagged key={selected.id} tag={selected} query={query} /> : data && <p class="empty">Tag not found.</p>}
      </> : <>
        <header class="section-head">
          <h1>Tags</h1>
          <FilterField label="Filter tags" placeholder="Filter tags" value={query} onChange={(text) => navigate(searchLink(text, '/tags'), { replace: true })} />
        </header>
        <ul class="lists">
          {matches?.map(({ id, name, count }) => (
            <li key={id}>
              <a href={tagLink(name)}><span class="min-w-0 wrap-anywhere">{name}</span><b>{count || 'Unused'}</b></a>
            </li>
          ))}
        </ul>
        {matches?.length === 0 && <p class="empty">{query.trim() ? 'No matching tags' : 'No tags yet'}</p>}
      </>}
    </main>
  );
}
