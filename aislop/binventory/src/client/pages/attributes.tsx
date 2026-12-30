import { SCANNED, type Attribute } from '../../shared/attributes.js';
import { pairingName } from '../../shared/pairing.js';
import { api } from '../api.js';
import { ATTRIBUTE_TYPES, DefinitionFields, NEW_ATTRIBUTE, type Definition } from '../attributes.js';
import { ask, Dialog, useContent } from '../dialog.js';
import { useAction, useDraft, useRepeatedSave } from '../hooks.js';
import { queries, useServer } from '../server.js';
import { Problem, useTitle } from '../ui.js';

const count = (things: number) => `${things} ${things === 1 ? 'thing' : 'things'}`;

interface FormProps {
  initial: Attribute | 'new';
  onClose: () => void;
  onSave: () => void;
}

function DefinitionForm({ initial, onClose, onSave }: FormProps) {
  const before = initial === 'new' ? NEW_ATTRIBUTE : initial;
  const [draft, setDraft] = useDraft<Definition>('attribute definition', before);
  const { busy, error, run } = useAction();
  const add = useRepeatedSave('new attribute');
  const name = draft.name.trim();
  const changed = name !== before.name || draft.type !== before.type;
  useContent({ isUnsaved: changed, isSending: busy });
  return (
    <form
      class="form"
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          if (initial === 'new') await add((key) => api.addAttribute(name, draft.type, key));
          else await api.renameAttribute(initial.id, name);
          onSave();
        });
      }}
    >
      <DefinitionFields draft={draft} onChange={setDraft} rename={initial !== 'new'} />
      <Problem text={error} />
      <div class="buttons sticky">
        <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="submit" class="primary" disabled={busy || !name || !changed}>
          {initial === 'new' ? 'Create attribute' : 'Rename'}
        </button>
      </div>
    </form>
  );
}

export function AttributesPage() {
  useTitle('Attributes');
  const { data, error, reload } = useServer(queries.attributes);
  const { busy, error: failed, run } = useAction();
  const [editing, setEditing] = useDraft<Attribute | 'new' | null>('attribute', null);
  const remove = async ({ id, name, things }: Attribute) => {
    const note = things ? `This also removes its value from ${count(things)}.` : 'Nothing uses it yet.';
    if (!(await ask({ question: `Delete the attribute “${name}”?`, note, yes: 'Delete' }))) return;
    void run(async () => {
      try {
        await api.removeAttribute(id, things);
      } finally {
        await reload();
      }
    });
  };

  return (
    <main>
      <h1>Attributes</h1>
      <p>Extra fields you can add to assets and consumables. Renaming one changes its name everywhere.</p>
      <div class="buttons">
        <button type="button" onClick={() => setEditing('new')}>New attribute</button>
      </div>
      <Problem text={error} />
      <Problem text={failed} reveal />
      <ul>
        {data?.map((attribute) => (
          <li key={attribute.id} class="flex items-center justify-between gap-2 border-b border-line py-3">
            <div class="min-w-0 flex-1 wrap-anywhere">
              <b>{attribute.name}</b>
              <small class="block">{ATTRIBUTE_TYPES[attribute.type]} · {count(attribute.things)}</small>
            </div>
            {attribute.id === SCANNED || pairingName(attribute.name) ? <small>Built in</small> : (
              <>
                <button type="button" disabled={busy} onClick={() => setEditing(attribute)}>Rename</button>
                <button type="button" disabled={busy} onClick={() => remove(attribute)}>Delete</button>
              </>
            )}
          </li>
        ))}
      </ul>
      {editing && (
        <Dialog title={editing === 'new' ? 'New attribute' : `Rename ${editing.name}`} onClose={() => setEditing(null)}>
          {(close, finish) => <DefinitionForm initial={editing} onClose={close} onSave={finish} />}
        </Dialog>
      )}
    </main>
  );
}
