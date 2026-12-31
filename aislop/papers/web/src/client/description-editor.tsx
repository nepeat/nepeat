import { Editor } from '@aislop/frontend/editor';
import { markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView, highlightActiveLine, keymap } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useLayoutEffect, useRef } from 'preact/hooks';

function showCaret(editor: EditorView) {
  if (!editor.hasFocus) return;
  const caret = editor.coordsAtPos(editor.state.selection.main.head);
  if (!caret) return editor.dispatch({ scrollIntoView: true });
  const box = editor.scrollDOM.getBoundingClientRect();
  if (caret.bottom > box.bottom) editor.scrollDOM.scrollTop += caret.bottom - box.bottom + 4;
  else if (caret.top < box.top) editor.scrollDOM.scrollTop += caret.top - box.top - 4;
}

const extensions = [
  markdownLanguage,
  EditorView.updateListener.of(({ docChanged, state, view }) => {
    if (docChanged && view.hasFocus && state.selection.main.head === state.doc.length) {
      view.scrollDOM.scrollTop = view.scrollDOM.scrollHeight;
    }
  }),
  highlightActiveLine(),
  EditorView.theme({ '.cm-line': { paddingRight: '0.6rem' } }),
  keymap.of(markdownKeymap),
  EditorView.contentAttributes.of({ autocapitalize: 'sentences', autocorrect: 'on', spellcheck: 'true' }),
  syntaxHighlighting(HighlightStyle.define([
    { tag: tags.list, color: 'var(--good)' },
    { tag: tags.quote, color: 'var(--quiet)', fontStyle: 'italic' },
    { tag: [tags.heading, tags.strong], color: 'var(--code-keyword)', fontWeight: 'bold' },
    { tag: tags.emphasis, color: 'var(--warn)', fontStyle: 'italic' },
    { tag: [tags.link, tags.url], color: 'var(--code-name)', textDecoration: 'underline' },
    { tag: tags.monospace, color: 'var(--warn)', background: 'var(--fill)' },
  ])),
];

interface DescriptionEditorProps {
  initial: string;
  focus: boolean;
  readOnly: boolean;
  onChange: (value: string) => void;
}

export function DescriptionEditor({ initial, focus, readOnly, onChange }: DescriptionEditorProps) {
  const view = useRef<EditorView>(null);
  useLayoutEffect(() => {
    const editor = view.current!;
    const panel = editor.dom.closest<HTMLElement>('.description')!;
    const paper = panel.closest<HTMLElement>('.paper')!;
    const viewport = window.visualViewport;
    function reveal() {
      if (!editor.hasFocus) return;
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
    function resized() {
      reveal();
      showCaret(editor);
    }
    if (focus) editor.focus();
    reveal();
    let frame: number;
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(resized);
    });
    resize.observe(paper);
    resize.observe(editor.dom);
    editor.scrollDOM.addEventListener('scroll', reveal);
    viewport?.addEventListener('resize', resized);
    viewport?.addEventListener('scroll', reveal);
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
      editor.scrollDOM.removeEventListener('scroll', reveal);
      viewport?.removeEventListener('resize', resized);
      viewport?.removeEventListener('scroll', reveal);
    };
  }, []);
  return <Editor view={view} label="Description" initial={initial} extensions={extensions} readOnly={readOnly} onChange={onChange} />;
}
