import { Editor } from '@aislop/frontend/editor';
import { javascript } from '@codemirror/lang-javascript';
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import { StateEffect, StateField } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useEffect, useMemo, useRef } from 'preact/hooks';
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
  const editor = useRef<EditorView>(null);
  const latest = useRef(onCheck);
  latest.current = onCheck;

  const extensions = useMemo(() => {
    const check = (view: EditorView): Diagnostic[] => {
      const mistakes = checkScript(view.state.doc.toString());
      latest.current(mistakes);
      if (mistakes.length === 0) return failureOf(view);
      return mistakes.map(({ from, to, message }) => ({ from, to, message, severity: 'error' }));
    };
    return [
      failureField,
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
    ];
  }, []);

  useEffect(() => editor.current?.dispatch({ effects: setFailure.of(failure) }), [failure]);

  return <Editor view={editor} label={label} initial={initial} extensions={extensions} onChange={onChange} />;
}
