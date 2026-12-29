import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ThingNote } from '../shared/types.js';
import { Icon } from './icons.js';
import { Field } from './ui.js';

export type NoteDraft = Omit<ThingNote, 'id'>;
export const blankNote: NoteDraft = { text: '', critical: false, ai: false };
export const completeNote = ({ text, ai, model }: NoteDraft) => !!text.trim() && (!ai || !!model?.trim());
export const noteOf = ({ text, critical, ai, model }: NoteDraft): NoteDraft => ({ text, critical, ai, ...(ai && { model }) });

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
        <textarea rows={clear ? 2 : 3} required maxLength={4000} value={text} onInput={(event) => change({ ...note, text: event.currentTarget.value })} />
      </Field>
      <div class="ticks">
        <label><input type="checkbox" checked={critical} onChange={() => change({ ...note, critical: !critical })} />Critical</label>
        <label><input type="checkbox" checked={ai} onChange={() => change({ ...note, ai: !ai })} />AI</label>
        {clear && <button type="button" class="link" onClick={clear}>Clear note</button>}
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
  if (!note) return <button type="button" class="link new-note" onClick={() => {
    change(blankNote);
    setEditing(true);
  }}><Icon name="add" />{label}</button>;
  if (editing || !completeNote(note)) return <div ref={box}><NoteFields note={note} change={change} clear={clear} /></div>;
  return (
    <div class={`carried-note${note.critical ? ' critical-note' : ''}`}>
      <button type="button" onClick={() => setEditing(true)}>
        <strong>{note.critical ? 'Critical' : 'Note'}{note.ai && ' · AI'}</strong>
        <span>{note.text}</span>
      </button>
      <button type="button" class="link" onClick={clear}>Clear note</button>
    </div>
  );
}
