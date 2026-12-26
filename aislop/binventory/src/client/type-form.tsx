import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { ProductInput } from '../shared/inputs.js';
import type { Product } from '../shared/types.js';
import { api } from './api.js';
import { useAction, useDraft } from './hooks.js';
import { useLabelPhotos, type Proposal } from './label-photos.js';
import { addLine, linesOf, removeLine } from './lines.js';
import { NewProductFields, type NewProduct } from './product-fields.js';
import { Problem } from './ui.js';

const FIELDS = ['name', 'vendor', 'model', 'partNumber'] as const;

function apply(draft: NewProduct, { field, value }: Proposal, isWanted: boolean): NewProduct {
  if (field === 'partNumber') {
    return { ...draft, partNumbers: (isWanted ? addLine : removeLine)(draft.partNumbers, value) };
  }
  const key = field === 'name' ? 'typeName' : field === 'vendor' || field === 'model' ? field : null;
  if (!key || (!isWanted && draft[key] !== value)) return draft;
  return { ...draft, [key]: isWanted ? value : '' };
}

interface FormProps {
  initial: NewProduct;
  submit: string;
  onSave: (input: ProductInput) => Promise<unknown>;
  /** More buttons next to the one that saves. */
  children?: ComponentChildren;
}

/** The form of a type, for its page and for a dialog on top of another form. */
export function TypeForm({ initial, submit, onSave, children }: FormProps) {
  const [draft, setDraft] = useDraft('new type', initial);
  const { busy, error, run } = useAction();
  const label = useLabelPhotos({
    fields: FIELDS,
    onDecide: (proposal, isWanted) => setDraft((before) => apply(before, proposal, isWanted)),
    submit,
  });
  return (
    <form
      class="form"
      onSubmit={(event) => {
        event.preventDefault();
        const { typeName: name, vendor, model, partNumbers } = draft;
        void run(() => onSave({ name, vendor, model, partNumbers: linesOf(partNumbers) }));
      }}
    >
      {label.panel}
      <NewProductFields draft={draft} onChange={(change) => setDraft({ ...draft, ...change })} />
      <Problem text={error} />
      <div class="buttons sticky">
        {children}
        <button type="submit" class="primary wide" disabled={busy || !draft.typeName.trim()}>
          {submit}
        </button>
      </div>
    </form>
  );
}

interface DialogProps {
  initial: NewProduct;
  onAdded: (product: Product) => void;
  onClose: () => void;
}

/** Adds a type without leaving the page. Render it outside of any other form. */
export function NewTypeDialog({ initial, onAdded, onClose }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => dialog.current?.showModal(), []);
  // Closing it, and not only removing it, gives the focus back to the button that opened it.
  const close = () => dialog.current?.close();
  return (
    <dialog ref={dialog} class="dialog" aria-labelledby={title} onClose={onClose}>
      <h2 id={title}>New type</h2>
      <TypeForm
        initial={initial}
        submit="Add the type"
        onSave={async (input) => {
          onAdded(await api.addProduct(input));
          close();
        }}
      >
        <button type="button" onClick={close}>
          Cancel
        </button>
      </TypeForm>
    </dialog>
  );
}
