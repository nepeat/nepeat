import { lexer, type MarkedToken, type Token } from 'marked';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Paper } from '../shared/types.js';
import { type Decisions, useDraftSave } from './decisions.js';
import { Icon } from './icons.js';
import { descriptionDrafts } from './server.js';
import { Dialog, answers, isEnter, outlined } from './ui.js';
import { useRedaction } from './cover.js';

const list = 'list-[revert] pl-6';
const code = 'bg-fill text-[0.95em]';
const plainText = 'm-0! whitespace-pre-wrap';
const markdown = 'markdown rounded-md bg-surface p-4 [&>*+*]:mt-2';
const heading = 'font-condensed text-lg leading-[1.3] font-semibold';
const buttons = `${answers} items-center justify-end`;
/** The names are for the editor and for installed.ts. */
const writing = 'description writing mb-4 grid grid-cols-1 gap-2 [&_[role=alert]]:text-bad ' +
  '[&_.cm-editor]:h-[clamp(3rem,var(--available,100dvh)_-_6rem,14rem)] [&_.cm-editor]:transition-none [&_.cm-editor]:[--editor-min-height:0]';

function render(tokens: Token[]): ComponentChildren {
  return tokens.map(token => {
    const t = token as MarkedToken;
    switch (t.type) {
      case 'paragraph': return <p>{render(t.tokens)}</p>;
      case 'heading': return <h3>{render(t.tokens)}</h3>;
      case 'strong': return <strong>{render(t.tokens)}</strong>;
      case 'em': return <em>{render(t.tokens)}</em>;
      case 'del': return <del>{render(t.tokens)}</del>;
      case 'blockquote': return <blockquote class="mx-0 mb-0 border-0 border-l-3 border-line pl-3">{render(t.tokens)}</blockquote>;
      case 'list': return t.ordered ? <ol class={list} start={t.start || 1}>{render(t.items)}</ol> : <ul class={list}>{render(t.items)}</ul>;
      case 'list_item': return <li>{render(t.tokens)}</li>;
      case 'checkbox': return t.checked ? '☑ ' : '☐ ';
      case 'codespan': return <code class={code}>{t.text}</code>;
      case 'code': return <pre class={plainText}><code class={code}>{t.text}</code></pre>;
      case 'hr': return <hr class="mb-0 border-0 border-t border-line" />;
      case 'br': return <br />;
      case 'link': {
        const url = URL.parse(t.href);
        const label = render(t.tokens);
        return url && (url.protocol === 'https:' || url.protocol === 'http:') ?
          <a href={url.href} target="_blank" rel="noopener noreferrer">{label}</a> : label;
      }
      case 'image': case 'escape': return t.text;
      case 'text': return t.tokens ? render(t.tokens) : t.text;
      case 'space': case 'def': return null;
      default: return t.raw;
    }
  });
}

function withoutEmptyItem(text: string) {
  if (!/\n[ \t]*(?:[-*+]|\d+[.)])[ \t]*$/.test(text)) return text;
  const last = lexer(text).at(-1);
  return last?.type === 'list' && last.items.length > 1 && last.items.at(-1)?.text === ''
    ? text.slice(0, text.lastIndexOf('\n')) : text;
}

function Markdown({ text }: { text: string }) {
  try {
    return <div class={markdown}>{render(lexer(text, { gfm: true, breaks: true }))}</div>;
  } catch {
    return <pre class={plainText}>{text}</pre>;
  }
}

let loadedEditor: typeof import('./description-editor.js') | undefined;

export function Description({ doc, decisions }: { doc: Paper; decisions: Decisions }) {
  const text = doc.description ?? '';
  const { match, hide } = useRedaction();
  const [revealed, reveal] = useState(false);
  const [draft, setDraft] = useState(() => descriptionDrafts.get(doc.id));
  const [discarding, confirmDiscard] = useState(false);
  const restored = useRef(!!draft);
  const covered = !!(match && !revealed);
  const editing = draft !== undefined && !covered;
  const [editor, setEditor] = useState(loadedEditor);
  const [unavailable, setUnavailable] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const submitted = useRef<string | undefined>(undefined);
  const guard = useDraftSave(doc, draft?.base, 'description', decisions.busy, (description, revision) => {
    submitted.current = description;
    decisions.save(doc, { revision, action: 'describe', description }, description ? 'Description saved' : 'Description removed');
  });
  function close() {
    confirmDiscard(false);
    submitted.current = undefined;
    restored.current = false;
    descriptionDrafts.delete(doc.id);
    guard.cancel();
    reveal(false);
    setDraft(undefined);
    requestAnimationFrame(() => toggle.current?.focus({ preventScroll: true }));
  }
  useLayoutEffect(() => {
    const savedWhileClosed = restored.current && draft && withoutEmptyItem(draft.text) === text && !descriptionDrafts.has(doc.id);
    if (!decisions.busy && (submitted.current === text || savedWhileClosed)) close();
  }, [decisions.busy, text]);
  useLayoutEffect(() => {
    if (editor) return;
    const load = () => {
      void import('./description-editor.js').then(module => {
        loadedEditor = module;
        setEditor(module);
      }, () => setUnavailable(true));
    };
    if (editing) return load();
    if (typeof requestIdleCallback === 'function') {
      const idle = requestIdleCallback(load);
      return () => cancelIdleCallback(idle);
    }
    const timer = setTimeout(load, 0);
    return () => clearTimeout(timer);
  }, [editing, editor]);
  if (draft !== undefined && covered) return <section class={writing}>
    <div class={buttons}>
      <button class={outlined} onClick={close}>Cancel</button>
      <button class="primary" onClick={() => reveal(true)}>Show original to edit</button>
    </div>
  </section>;
  if (draft === undefined) return <section class="description mb-4">
    <button class={`plain gap-2 ${heading} [&>.icon]:size-[1.1rem]`} ref={toggle} aria-label={text ? 'Edit description' : 'Add description'}
      onClick={() => setDraft({ base: { revision: doc.revision, value: text }, text })} disabled={decisions.busy}>
      {text ? <>Description<Icon name="edit" /></> : <><Icon name="add" />Description</>}
    </button>
    {text && (match ? <div class={`${markdown} whitespace-pre-wrap`}>{hide(text)}</div> : <Markdown text={text} />)}
  </section>;
  const description = draft.text.trim() ? withoutEmptyItem(draft.text) : '';
  const limit = Math.max(text.length, 20_000);
  const canSave = draft.text !== text && description !== text && description.length <= limit;
  function save() {
    if (decisions.busy || !canSave) return;
    guard.save(description);
  }
  return <><section class={writing} onKeyDownCapture={e => {
    if ((e.ctrlKey || e.metaKey) && isEnter(e)) {
      e.preventDefault();
      e.stopPropagation();
      save();
    }
  }} onKeyDown={e => {
    e.stopPropagation();
    if (e.key !== 'Escape' || e.isComposing || decisions.busy) return;
    e.preventDefault();
    if (draft.text !== draft.base.value) confirmDiscard(true);
    else close();
  }}>
    <div><span class={heading}>Description</span>
      {description.length > limit && <small role="alert"> · Over {limit.toLocaleString()} characters</small>}
    </div>
    {editor ? <editor.DescriptionEditor initial={draft.text} focus={!restored.current || revealed} readOnly={decisions.busy} onChange={text => {
      submitted.current = undefined;
      guard.cancel();
      const next = { base: draft.base, text };
      if (text === draft.base.value) descriptionDrafts.delete(doc.id);
      else descriptionDrafts.set(doc.id, next);
      setDraft(next);
    }} /> :
      unavailable ? <small role="alert">Could not load the editor. Reload the page to try again.</small> : <small role="status">Loading…</small>}
    <div class={buttons}>
      <small class="mr-auto">Markdown</small>
      <button class={outlined} disabled={decisions.busy} onClick={close}>Cancel</button>
      <button class="primary" disabled={decisions.busy || !canSave} onClick={save}>Save</button>
    </div>
  </section>{guard.compare}
    {discarding && <Dialog title="Discard description changes?" close={() => confirmDiscard(false)}>
      <div class={`${answers} justify-end`}>
        <button class="plain text-bad" onClick={close}>Discard</button>
        <button class="primary" onClick={() => confirmDiscard(false)}>Keep editing</button>
      </div>
    </Dialog>}
  </>;
}
