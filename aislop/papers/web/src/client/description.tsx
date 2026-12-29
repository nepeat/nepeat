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

export function Description({ doc, decisions }: { doc: Paper; decisions: Decisions }) {
  const text = doc.description ?? '';
  const { match, hide } = useRedaction();
  const [revealed, reveal] = useState(false);
  const [draft, setDraft] = useState<string>();
  const covered = !!(match && !revealed);
  const editing = draft !== undefined && !covered;
  const field = useRef<HTMLTextAreaElement>(null);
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
    if (!editing) return;
    const input = field.current!;
    const panel = input.closest<HTMLElement>('.description')!;
    const paper = panel.closest<HTMLElement>('.paper')!;
    const viewport = window.visualViewport;
    function reveal() {
      if (document.activeElement !== input) return;
      const height = viewport && viewport.height > 0 ? viewport.height : innerHeight;
      const bounds = paper.getBoundingClientRect();
      const inset = parseFloat(getComputedStyle(paper).getPropertyValue('--inset-top')) || 0;
      const top = Math.max(viewport?.offsetTop ?? 0, bounds.top, inset) + 16;
      const bottom = Math.min((viewport?.offsetTop ?? 0) + height, bounds.bottom) - 16;
      panel.style.setProperty('--available', `${bottom - top}px`);
      const rect = panel.getBoundingClientRect();
      if (rect.bottom > bottom) paper.scrollTop += rect.bottom - bottom;
      else if (rect.top < top) paper.scrollTop += rect.top - top;
    }
    input.focus({ preventScroll: true });
    reveal();
    viewport?.addEventListener('resize', reveal);
    viewport?.addEventListener('scroll', reveal);
    return () => {
      viewport?.removeEventListener('resize', reveal);
      viewport?.removeEventListener('scroll', reveal);
    };
  }, [editing]);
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
  return <section class="description writing" onKeyDown={e => {
    e.stopPropagation();
    if (e.key === 'Escape' && !e.isComposing && !decisions.busy) close();
    if ((e.ctrlKey || e.metaKey) && isEnter(e)) { e.preventDefault(); save(); }
  }}>
    <div><label for="description">Description</label>
      {description.length > limit && <small role="alert"> · Over {limit.toLocaleString()} characters</small>}
    </div>
    <textarea id="description" ref={field} rows={6} value={draft} readOnly={decisions.busy}
      onInput={e => setDraft(e.currentTarget.value)} />
    <div class="answers">
      <small>Markdown</small>
      <button class="outlined" disabled={decisions.busy} onClick={close}>Cancel</button>
      <button class="primary" disabled={decisions.busy || !canSave} onClick={save}>Save</button>
    </div>
  </section>;
}
