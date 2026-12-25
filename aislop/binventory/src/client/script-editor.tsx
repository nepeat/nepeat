import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import { EditorState, StateEffect, StateField } from '@codemirror/state';
import { EditorView, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useEffect, useRef } from 'preact/hooks';
import { checkScript, type Mistake } from './script-check.js';

/** What went wrong when the script ran. */
export interface Failure {
  problem: string;
  line?: number;
}

interface ScriptEditorProps {
  label: string;
  initial: string;
  failure: Failure | undefined;
  onChange: (source: string) => void;
  onCheck: (mistakes: Mistake[]) => void;
}

const colours = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.controlKeyword], color: 'var(--code-keyword)' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: 'var(--code-text)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--code-value)' },
  { tag: [tags.propertyName, tags.function(tags.variableName)], color: 'var(--code-name)' },
  { tag: tags.comment, color: 'var(--quiet)', fontStyle: 'italic' },
]);

const theme = EditorView.theme({
  '&': { border: '1.5px solid var(--line)', borderRadius: 'var(--radius)', background: 'var(--surface)' },
  '&.cm-focused': { outline: '3px solid var(--ink)', outlineOffset: '2px' },
  '.cm-scroller': { minHeight: '14rem', fontFamily: 'ui-monospace, monospace', fontSize: '1rem', lineHeight: 1.5 },
  '.cm-content': { padding: '0.6rem 0', caretColor: 'var(--ink)' },
  '.cm-gutters': { borderRadius: 'var(--radius) 0 0 var(--radius)', background: 'none', border: 0, color: 'var(--quiet)' },
  '.cm-activeLineGutter': { background: 'none', color: 'var(--ink)' },
  '.cm-tooltip': { maxWidth: '24rem', borderColor: 'var(--line)', background: 'var(--surface)', color: 'var(--ink)' },
  '&.cm-focused .cm-matchingBracket': { background: 'var(--fill)' },
});

const setFailure = StateEffect.define<Failure | undefined>();
const failureField = StateField.define<Failure | undefined>({
  create: () => undefined,
  update: (failure, { effects, docChanged }) => {
    const set = effects.find((effect) => effect.is(setFailure));
    return set ? (set.value as Failure | undefined) : docChanged ? undefined : failure;
  },
});

function failureOf({ state }: EditorView): Diagnostic[] {
  const failure = state.field(failureField);
  if (!failure?.line || failure.line > state.doc.lines) return [];
  const { from, to } = state.doc.line(failure.line);
  return [{ from, to, severity: 'error', message: failure.problem }];
}

export function ScriptEditor({ label, initial, failure, onChange, onCheck }: ScriptEditorProps) {
  const parent = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | undefined>(undefined);
  const latest = useRef({ onChange, onCheck });
  latest.current = { onChange, onCheck };

  useEffect(() => {
    const check = (view: EditorView): Diagnostic[] => {
      const mistakes = checkScript(view.state.doc.toString());
      latest.current.onCheck(mistakes);
      if (mistakes.length === 0) return failureOf(view);
      return mistakes.map(({ from, to, message }) => ({ from, to, message, severity: 'error' }));
    };
    const view = new EditorView({
      parent: parent.current!,
      state: EditorState.create({
        doc: initial,
        extensions: [
          failureField,
          lineNumbers(),
          highlightActiveLineGutter(),
          history(),
          indentOnInput(),
          bracketMatching(),
          javascript(),
          syntaxHighlighting(colours),
          linter(check, {
            delay: 400,
            needsRefresh: ({ transactions }) =>
              transactions.some(({ effects }) => effects.some((effect) => effect.is(setFailure))),
          }),
          lintGutter(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': label, autocapitalize: 'off', autocorrect: 'off' }),
          EditorView.updateListener.of(({ docChanged, state }) => {
            if (docChanged) latest.current.onChange(state.doc.toString());
          }),
          theme,
        ],
      }),
    });
    editor.current = view;
    return () => view.destroy();
  }, []);

  useEffect(() => editor.current?.dispatch({ effects: setFailure.of(failure) }), [failure]);

  return <div ref={parent} />;
}
