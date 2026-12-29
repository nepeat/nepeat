import { lexer, type MarkedToken, type Token } from 'marked';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Paper } from '../shared/types.js';
import type { Decisions } from './decisions.js';
import { Icon } from './icons.js';
import { isEnter } from './ui.js';
import { useRedaction } from './cover.js';

function render(tokens: Token[]): ComponentChildren {
  return tokens.map(token => {
    const t = token as MarkedToken;
    switch (t.type) {
      case 'paragraph': return <p>{render(t.tokens)}</p>;
      case 'heading': return <h3>{render(t.tokens)}</h3>;
      case 'strong': return <strong>{render(t.tokens)}</strong>;
      case 'em': return <em>{render(t.tokens)}</em>;
      case 'del': return <del>{render(t.tokens)}</del>;
      case 'blockquote': return <blockquote>{render(t.tokens)}</blockquote>;
      case 'list': return t.ordered ? <ol start={t.start || 1}>{render(t.items)}</ol> : <ul>{render(t.items)}</ul>;
      case 'list_item': return <li>{render(t.tokens)}</li>;
      case 'checkbox': return t.checked ? '☑ ' : '☐ ';
      case 'codespan': return <code>{t.text}</code>;
      case 'code': return <pre><code>{t.text}</code></pre>;
      case 'hr': return <hr />;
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

function Markdown({ text }: { text: string }) {
  try {
    return <div class="markdown">{render(lexer(text, { gfm: true, breaks: true }))}</div>;
  } catch {
    return <pre>{text}</pre>;
  }
}

let loadedEditor: typeof import('./description-editor.js') | undefined;

export function Description({ doc, decisions }: { doc: Paper; decisions: Decisions }) {
  const text = doc.description ?? '';
  const { match, hide } = useRedaction();
  const [revealed, reveal] = useState(false);
  const [draft, setDraft] = useState<string>();
  const covered = !!(match && !revealed);
  const editing = draft !== undefined && !covered;
  const [editor, setEditor] = useState(loadedEditor);
  const [unavailable, setUnavailable] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const submitted = useRef<string | undefined>(undefined);
  function close() {
    submitted.current = undefined;
    reveal(false);
    setDraft(undefined);
    requestAnimationFrame(() => toggle.current?.focus({ preventScroll: true }));
  }
  useLayoutEffect(() => {
    if (!decisions.busy && submitted.current === text) close();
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
  if (draft !== undefined && covered) return <section class="description writing">
    <div class="answers">
      <button class="outlined" onClick={close}>Cancel</button>
      <button class="primary" onClick={() => reveal(true)}>Show original to edit</button>
    </div>
  </section>;
  if (draft === undefined) return <section class="description">
    <button class="plain" ref={toggle} aria-label={text ? 'Edit description' : 'Add description'}
      onClick={() => setDraft(text)} disabled={decisions.busy}>
      {text ? <>Description<Icon name="edit" /></> : <><Icon name="add" />Description</>}
    </button>
    {text && (match ? <div class="markdown" style={{ whiteSpace: 'pre-wrap' }}>{hide(text)}</div> : <Markdown text={text} />)}
  </section>;
  const description = draft.trim() ? draft : '';
  const limit = Math.max(text.length, 20_000);
  const canSave = description !== text && description.length <= limit;
  function save() {
    if (decisions.busy || !canSave) return;
    submitted.current = description;
    decisions.save(doc, { revision: doc.revision, action: 'describe', description }, description ? 'Description saved' : 'Description removed');
  }
  return <section class="description writing" onKeyDownCapture={e => {
    if ((e.ctrlKey || e.metaKey) && isEnter(e)) {
      e.preventDefault();
      e.stopPropagation();
      save();
    }
  }} onKeyDown={e => {
    e.stopPropagation();
    if (e.key === 'Escape' && !e.isComposing && !decisions.busy) close();
  }}>
    <div><span class="description-label">Description</span>
      {description.length > limit && <small role="alert"> · Over {limit.toLocaleString()} characters</small>}
    </div>
    {editor ? <editor.DescriptionEditor initial={draft} readOnly={decisions.busy} onChange={setDraft} /> :
      unavailable ? <small role="alert">Could not load the editor. Reload the page to try again.</small> : <small role="status">Loading…</small>}
    <div class="answers">
      <small>Markdown</small>
      <button class="outlined" disabled={decisions.busy} onClick={close}>Cancel</button>
      <button class="primary" disabled={decisions.busy || !canSave} onClick={save}>Save</button>
    </div>
  </section>;
}
