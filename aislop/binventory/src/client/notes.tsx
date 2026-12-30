import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ThingNote } from '../shared/types.js';
import { Icon } from './icons.js';
import { Field } from './ui.js';

export type NoteDraft = Omit<ThingNote, 'id'>;
export const blankNote: NoteDraft = { text: '', critical: false, ai: false };
export const completeNote = ({ text, ai, model }: NoteDraft) => !!text.trim() && (!ai || !!model?.trim());
export const noteOf = ({ text, critical, ai, model }: NoteDraft): NoteDraft => ({ text, critical, ai, ...(ai && { model }) });

export const criticalNote = 'critical-note border-2 border-bad bg-[color-mix(in_srgb,var(--bad)_8%,var(--surface))] [&_strong]:text-bad';
const tick = 'items-center gap-2! p-3!';

interface Fields {
  note: NoteDraft;
  change: (note: NoteDraft) => void;
  clear?: () => void;
}

export function NoteFields({ note, change, clear }: Fields) {
  const { text, critical, ai, model = '' } = note;
  return (
    <div class="note-form">
      <Field label="Note">
        <textarea class="block" rows={clear ? 2 : 3} required maxLength={4000} value={text} onInput={(event) => change({ ...note, text: event.currentTarget.value })} />
      </Field>
      <div class="ticks flex flex-wrap items-center">
        <label class={tick}><input type="checkbox" checked={critical} onChange={() => change({ ...note, critical: !critical })} />Critical</label>
        <label class={tick}><input type="checkbox" checked={ai} onChange={() => change({ ...note, ai: !ai })} />AI</label>
        {clear && <button type="button" class="link ml-auto px-3" onClick={clear}>Clear note</button>}
      </div>
      {ai && (
        <Field label={clear ? 'AI model' : 'Model'}>
          <input required maxLength={200} value={model} onInput={(event) => change({ ...note, model: event.currentTarget.value })} />
        </Field>
      )}
    </div>
  );
}

interface NewNoteProps {
  note: NoteDraft | undefined;
  change: (note: NoteDraft | undefined) => void;
  label?: string;
}

export function NewNote({ note, change, label = 'Write note' }: NewNoteProps) {
  const [editing, setEditing] = useState(!!note && !completeNote(note));
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (editing) box.current?.querySelector('textarea')?.focus();
  }, [editing]);
  const clear = () => {
    change(undefined);
    setEditing(false);
  };
  if (!note) return <button type="button" class="link mt-2" onClick={() => {
    change(blankNote);
    setEditing(true);
  }}><Icon name="add" />{label}</button>;
  if (editing || !completeNote(note)) return <div ref={box}><NoteFields note={note} change={change} clear={clear} /></div>;
  return (
    <div class={`carried-note mt-3 flex items-center gap-3 rounded-md px-3 py-1 ${note.critical ? criticalNote : 'bg-surface'}`}>
      <button type="button" class="min-w-0 flex-1 justify-start bg-transparent p-0 [font:inherit]" onClick={() => setEditing(true)}>
        <strong>{note.critical ? 'Critical' : 'Note'}{note.ai && ' · AI'}</strong>
        <span class="truncate">{note.text}</span>
      </button>
      <button type="button" class="link" onClick={clear}>Clear note</button>
    </div>
  );
}
