import type { ComponentChildren } from 'preact';
import type { ProductInput } from '../shared/inputs.js';
import type { Product } from '../shared/types.js';
import { api } from './api.js';
import { Dialog, useContent } from './dialog.js';
import { useAction, useDraft } from './hooks.js';
import { useLabelPhotos, type ConfirmField, type Proposal } from './label-photos.js';
import { decideLine, linesOf } from './lines.js';
import { Lookup } from './lookup.js';
import { NewProductFields, useKnownTypes, type NewProduct } from './product-fields.js';
import { Problem } from './ui.js';

const FIELDS = ['name', 'vendor', 'model', 'partNumber'] as const;

const keyOf = (field: ConfirmField) => (field === 'name' ? 'typeName' : field === 'vendor' || field === 'model' ? field : null);

function apply(draft: NewProduct, { field, value, before = '' }: Proposal, isWanted: boolean): NewProduct {
  if (field === 'partNumber') {
    return { ...draft, partNumbers: decideLine(draft.partNumbers, value, before, isWanted) };
  }
  const key = keyOf(field);
  if (!key || (!isWanted && draft[key] !== value)) return draft;
  return { ...draft, [key]: isWanted ? value : before };
}

interface FormProps {
  initial: NewProduct;
  submit: string;
  onSave: (input: ProductInput, requestId: string) => Promise<unknown>;
  /** Uses a type that is there already instead. Without it, none are shown. */
  onUse?: (product: Product) => void;
  /** What the button for that says. */
  action?: string;
  /** What else saving does. */
  note?: (draft: NewProduct) => string | null;
  /** More buttons next to the one that saves. */
  children?: ComponentChildren;
}

/** The form of a type, for its page and for a dialog on top of another form. */
export function TypeForm({ initial, submit, onSave, onUse, action, note, children }: FormProps) {
  const [draft, setDraft] = useDraft('new type', initial);
  const [requestId] = useDraft('type request', crypto.randomUUID());
  const { busy, error, run } = useAction();
  const { products, problem } = useKnownTypes(!!onUse);
  const label = useLabelPhotos({
    form: 'the type form',
    lookup: <Lookup draft={draft} onApply={(change: Partial<NewProduct>) => setDraft((before) => ({ ...before, ...change }))} onUse={onUse} action={action} />,
    fields: onUse ? ['product', ...FIELDS] : FIELDS,
    contentOf: (field) => {
      if (field === 'partNumber') return draft.partNumbers;
      const key = keyOf(field);
      return key ? draft[key] : '';
    },
    onDecide: (proposal, isWanted) => {
      if (proposal.product && isWanted) onUse?.(proposal.product);
      else setDraft((before) => apply(before, proposal, isWanted));
    },
    submit,
  });
  const isChanged = (Object.keys(initial) as (keyof NewProduct)[]).some((key) => draft[key] !== initial[key]);
  useContent({ isUnsaved: label.hasPhotos || isChanged, isSending: busy });
  return (
    <form
      class="form"
      inert={busy}
      onSubmit={(event) => {
        event.preventDefault();
        const { typeName: name, vendor, model, partNumbers } = draft;
        void run(() => onSave({ name, vendor, model, partNumbers: linesOf(partNumbers), another: true }, requestId));
      }}
    >
      {label.panel}
      {problem}
      <NewProductFields
        draft={draft}
        onChange={(change) => setDraft({ ...draft, ...change })}
        products={products}
        onUse={(product) => onUse?.(product)}
        {...(action && { action })}
      />
      {note && <p role="status">{draft.typeName.trim() && note(draft)}</p>}
      <Problem text={error} reveal />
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
  /** Gets the new type, or one that was there already. */
  onChosen: (product: Product) => void;
  onClose: () => void;
}

/** Adds a type without leaving the page, or takes one that is there already. */
export function NewTypeDialog({ initial, onChosen, onClose }: DialogProps) {
  return (
    <Dialog title="New type" onClose={onClose}>
      {(close, finish, isSending) => {
        const choose = (product: Product) => {
          onChosen(product);
          finish();
        };
        return (
          <TypeForm initial={initial} submit="Add the type" onSave={async (input, key) => choose(await api.addProduct(input, key))} onUse={choose}>
            <button type="button" disabled={isSending} onClick={close}>
              Cancel
            </button>
          </TypeForm>
        );
      }}
    </Dialog>
  );
}
