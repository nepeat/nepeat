import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import type { RefObject } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';

const theme = EditorView.theme({
  '&': { border: '1.5px solid var(--line)', borderRadius: 'var(--radius)', background: 'var(--surface)' },
  '&.cm-focused': { outline: '3px solid var(--ink)', outlineOffset: '2px' },
  '.cm-scroller': { minHeight: 'var(--editor-min-height, 14rem)', fontFamily: 'ui-monospace, monospace', fontSize: '1rem', lineHeight: 1.5 },
  '.cm-content': { padding: '0.6rem 0', caretColor: 'var(--ink)' },
  '.cm-gutters': { borderRadius: 'var(--radius) 0 0 var(--radius)', background: 'none', border: 0, color: 'var(--quiet)' },
  '.cm-activeLine': { background: 'color-mix(in srgb, var(--fill) 60%, transparent)' },
  '.cm-activeLineGutter': { background: 'none', color: 'var(--ink)' },
  '.cm-tooltip': { maxWidth: '24rem', borderColor: 'var(--line)', background: 'var(--surface)', color: 'var(--ink)' },
  '&.cm-focused .cm-matchingBracket': { background: 'var(--fill)' },
});

interface EditorProps {
  label: string;
  initial: string;
  extensions: Extension;
  view: RefObject<EditorView | null>;
  readOnly?: boolean;
  onChange: (value: string) => void;
}

const locked = new Compartment();

export function Editor({ label, initial, extensions, view, readOnly = false, onChange }: EditorProps) {
  const parent = useRef<HTMLDivElement>(null);
  const change = useRef(onChange);
  change.current = onChange;

  useLayoutEffect(() => {
    const editor = new EditorView({
      parent: parent.current!,
      doc: initial,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        history(),
        extensions,
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': label }),
        EditorView.updateListener.of(({ docChanged, state }) => {
          if (docChanged) change.current(state.doc.toString());
        }),
        locked.of(EditorState.readOnly.of(readOnly)),
        theme,
      ],
    });
    view.current = editor;
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, []);

  useLayoutEffect(() => {
    const editor = view.current!;
    if (editor.state.readOnly !== readOnly) editor.dispatch({ effects: locked.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly]);

  return <div ref={parent} />;
}
