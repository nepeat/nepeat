import { SCANNED, type Attribute, type AttributeEdit, type AttributeType, type AttributeValue } from '../shared/attributes.js';
import type { Thing } from '../shared/types.js';
import { api } from './api.js';
import { formatDate } from './format.js';
import { useAction, useLive, useRepeatedSave } from './hooks.js';
import { Icon } from './icons.js';
import { Choice, Facts, Field, Problem, type Fact } from './ui.js';
import { useKeptDraft } from './unfinished.js';

export const ATTRIBUTE_TYPES: Record<AttributeType, string> = {
  boolean: 'Yes or no',
  text: 'Text',
  number: 'Number',
  date: 'Date',
};

const inputs = {
  text: { type: 'text' },
  number: { type: 'number', step: 'any' },
  date: { type: 'date' },
} as const;
const scannedField: AttributeValue = { id: SCANNED, name: 'Scanned', type: 'boolean', value: 'false' };

export type Definition = Pick<Attribute, 'name' | 'type'>;
export const NEW_ATTRIBUTE: Definition = { name: '', type: 'boolean' };

interface DefinitionProps {
  draft: Definition;
  onChange: (draft: Definition) => void;
  rename?: boolean;
}

export function DefinitionFields({ draft, onChange, rename }: DefinitionProps) {
  return (
    <>
      <Field label="Attribute name">
        <input
          type="text"
          autocomplete="off"
          value={draft.name}
          onInput={(event) => onChange({ ...draft, name: event.currentTarget.value })}
        />
      </Field>
      {!rename && (
        <Choice
          label="What kind of value?"
          value={draft.type}
          options={Object.entries(ATTRIBUTE_TYPES) as [AttributeType, string][]}
          onChange={(type) => onChange({ ...draft, type })}
        />
      )}
    </>
  );
}

interface AddProps {
  used: Set<number>;
  onAdd: (attribute: Attribute) => void;
  onNew: () => void;
}

function AddAttribute({ used, onAdd, onNew }: AddProps) {
  const { data, error } = useLive(api.attributes, []);
  const available = data?.filter(({ id }) => !used.has(id));
  return (
    <>
      <div class="add-attribute">
        {!!available?.length && (
          <select
            aria-label="Add attribute"
            value=""
            onChange={(event) => {
              const next = available.find(({ id }) => id === Number(event.currentTarget.value));
              if (next) onAdd(next);
            }}
          >
            <option value="">Add attribute…</option>
            {available.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        )}
        <button type="button" onClick={onNew}>
          <Icon name="add" /> New attribute
        </button>
      </div>
      <Problem text={error} />
    </>
  );
}

interface FieldProps {
  field: AttributeValue;
  onChange: (value: string) => void;
  onRemove: () => void;
}

function AttributeField({ field: { name, type, value }, onChange, onRemove }: FieldProps) {
  return (
    <div class="attribute-field">
      {type === 'boolean' ? (
        <Choice label={name} value={value} options={[['true', 'Yes'], ['false', 'No']]} onChange={onChange} />
      ) : (
        <Field label={name}>
          <input
            {...inputs[type]}
            autocomplete="off"
            value={value}
            onInput={(event) => onChange(event.currentTarget.value)}
          />
        </Field>
      )}
      <button type="button" aria-label={`Remove ${name}`} onClick={onRemove}><Icon name="close" /></button>
    </div>
  );
}

interface AttributeDraft {
  fields: AttributeValue[];
  creating: Definition | null;
}

export function hasAttributeDraft(values: ReadonlyMap<string, unknown>) {
  const draft = values.get('attributes') as AttributeDraft | undefined;
  return Boolean(draft?.fields.length || draft?.creating);
}

export function useAttributes(initialValues: AttributeValue[], oneOff: boolean) {
  const [{ fields, creating }, setDraft] = useKeptDraft<AttributeDraft>('attributes', { fields: initialValues, creating: null });
  const { busy, error, run } = useAction();
  const add = useRepeatedSave('new attribute');
  const before = new Map(initialValues.map((field) => [field.id, field]));
  const current = new Map(fields.map((field) => [field.id, field]));
  const patch: AttributeEdit[] = [];
  for (const id of new Set([...before.keys(), ...current.keys()])) {
    const value = current.get(id)?.value.trim() || null;
    if (value !== (before.get(id)?.value ?? null)) patch.push({ id, value });
  }
  const used = new Set(current.keys());
  if (oneOff) used.add(SCANNED);
  const change = ({ id, name, type }: Pick<Attribute, 'id' | 'name' | 'type'>, value: string | null) => {
    if (value === null) current.delete(id);
    else current.set(id, { id, name, type, value });
    setDraft({ fields: [...current.values()], creating });
  };
  const define = (creating: Definition | null) => setDraft({ fields, creating });
  const create = () => run(async () => {
    if (!creating?.name.trim()) return;
    const { id, name, type } = await add((key) => api.addAttribute(creating.name.trim(), creating.type, key));
    setDraft(({ fields }) => ({ fields: [...fields, { id, name, type, value: '' }], creating: null }));
  });
  const checked = current.get(SCANNED)?.value === 'true';
  const scanned = oneOff && (
    <div class="ticks">
      <label title="There is a digital copy">
        <input
          type="checkbox"
          checked={checked}
          onChange={() => change(scannedField, !checked ? 'true' : before.has(SCANNED) ? 'false' : null)}
        />
        Scanned
      </label>
    </div>
  );
  const editor = (
    <>
      {fields.map((field) => !(oneOff && field.id === SCANNED) && (
        <AttributeField
          key={field.id}
          field={field}
          onChange={(value) => change(field, value)}
          onRemove={() => change(field, null)}
        />
      ))}
      {creating ? (
        <fieldset
          class="new-attribute"
          disabled={busy}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.isComposing) {
              event.preventDefault();
              void create();
            }
          }}
        >
          <legend>New attribute</legend>
          <DefinitionFields draft={creating} onChange={define} />
          <Problem text={error} />
          <div class="buttons">
            <button type="button" onClick={() => define(null)}>Cancel</button>
            <button type="button" class="primary" disabled={!creating.name.trim()} onClick={create}>Create attribute</button>
          </div>
        </fieldset>
      ) : (
        <AddAttribute
          used={used}
          onAdd={(field) => change(field, before.get(field.id)?.value ?? '')}
          onNew={() => define(NEW_ATTRIBUTE)}
        />
      )}
    </>
  );
  return { scanned, editor, patch, changed: patch.length > 0 || !!creating, defining: !!creating, busy };
}

interface AttributesProps {
  thing: Thing;
  version: string;
  values: AttributeValue[];
  refresh: () => Promise<void>;
}

export function Attributes({ thing, values, version, refresh }: AttributesProps) {
  const { busy, error, run } = useAction();
  const fields = thing.oneOffKind && !values.some(({ id }) => id === SCANNED) ? [scannedField, ...values] : values;
  if (!fields.length) return null;
  const toggle = (id: number, yes: boolean) => run(async () => {
    await api.update(thing.id, { version, attributes: [{ id, value: String(!yes) }] });
    await refresh();
  });
  const facts = fields.map(({ id, name, type, value }): Fact => {
    if (type === 'date') return [name, formatDate(value)];
    if (type === 'text' && /^https?:\/\/\S+$/i.test(value) && URL.canParse(value)) {
      return [name, <a href={value} rel="noreferrer" target="_blank">{value}</a>];
    }
    if (type !== 'boolean') return [name, value];
    const yes = value === 'true';
    return [name, (
      <button type="button" aria-label={name} aria-pressed={yes} disabled={busy} onClick={() => toggle(id, yes)}>
        {yes ? 'Yes' : 'No'}
      </button>
    )];
  });
  return (
    <div class="attribute-values">
      <Facts facts={facts} />
      <Problem text={error} />
    </div>
  );
}
