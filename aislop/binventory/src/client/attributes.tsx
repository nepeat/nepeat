import { isEnter } from '@aislop/frontend/events';
import { SCANNED, type Attribute, type AttributeEdit, type AttributeType, type AttributeValue, type NewAttributeEdit } from '../shared/attributes.js';
import { pairingName, UNIFI } from '../shared/pairing.js';
import type { Thing } from '../shared/types.js';
import { api } from './api.js';
import { formatDate } from './format.js';
import { useAction, useRepeatedSave } from './hooks.js';
import { useReloadLoss } from './reload.js';
import { queries, useServer } from './server.js';
import { Icon } from './icons.js';
import { PairingCard, PairingField, type PairingOffer } from './pairing-fields.js';
import { Choice, DateInput, Facts, Field, Problem, type Fact } from './ui.js';
import { useKeptDraft } from './unfinished.js';
import { useMayWrite } from './rights.js';

export const ATTRIBUTE_TYPES: Record<AttributeType, string> = {
  boolean: 'Yes or no',
  text: 'Text',
  number: 'Number',
  date: 'Date',
};

const inputs = {
  text: { type: 'text' },
  number: { type: 'number', step: 'any' },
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
  available: (Definition & { id?: number })[];
  error: string | undefined;
  onAdd: (attribute: Definition & { id?: number }) => void;
  onNew: () => void;
}

function AddAttribute({ available, error, onAdd, onNew }: AddProps) {
  return (
    <>
      <div class="mt-4 flex flex-wrap items-stretch gap-2">
        {available.length > 0 && (
          <select
            class="min-w-0 flex-[1_1_10.5rem]"
            aria-label="Add attribute"
            value=""
            onChange={(event) => {
              const next = available.find((field) => String(keyOf(field)) === event.currentTarget.value);
              if (next) onAdd(next);
            }}
          >
            <option value="">Add attribute…</option>
            {available.map((field) => <option key={keyOf(field)} value={keyOf(field)}>{field.name}</option>)}
          </select>
        )}
        <button type="button" class="flex-none" onClick={onNew}>
          <Icon name="add" /> New attribute
        </button>
      </div>
      <Problem text={error} />
    </>
  );
}

export type DraftAttribute = NewAttributeEdit & { id?: number };

interface FieldProps {
  field: DraftAttribute;
  onChange: (value: string) => void;
  onRemove: () => void;
}

function AttributeField({ field: { id, name, type, value }, onChange, onRemove }: FieldProps) {
  return (
    <div class={`flex items-end gap-2 *:first:min-w-0 *:first:flex-1 *:first:wrap-anywhere ${id === undefined ? 'flex-wrap' : ''}`}>
      {type === 'boolean' ? (
        <Choice label={name} value={value} options={[['true', 'Yes'], ['false', 'No']]} onChange={onChange} />
      ) : type === 'date' ? (
        <Field label={name}><DateInput value={value} onChange={onChange} /></Field>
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
      <button type="button" class="w-(--control) p-0" aria-label={`Remove ${name}`} onClick={onRemove}><Icon name="close" /></button>
      {id === undefined && <small class="w-full">New attribute on save</small>}
    </div>
  );
}

interface AttributeDraft {
  fields: DraftAttribute[];
  creating: Definition | null;
  withoutPairing?: boolean;
}

export function hasAttributeDraft(values: ReadonlyMap<string, unknown>) {
  const draft = values.get('attributes') as AttributeDraft | undefined;
  return Boolean(draft?.fields.length || draft?.creating);
}

const keyOf = (field: Definition & { id?: number }) => field.id ?? field.name.toLowerCase();

export function useAttributes(initialValues: AttributeValue[], oneOff: boolean, enabled: boolean, next: DraftAttribute[] = [], offer?: PairingOffer) {
  const [{ fields, creating }, setDraft] = useKeptDraft<AttributeDraft>('attributes', { fields: [...initialValues, ...next], creating: null },
    (kept) => kept.withoutPairing
      ? { fields: [...kept.fields, ...initialValues.filter((field) => pairingName(field.name))], creating: kept.creating }
      : kept);
  const { data: definitions = [], error: problem } = useServer({ ...queries.attributes, enabled });
  const choices: (Definition & { id?: number })[] = [...definitions];
  if (!definitions.some(({ name }) => pairingName(name) === UNIFI)) choices.push({ name: UNIFI, type: 'text' });
  const { busy, error, run } = useAction();
  const add = useRepeatedSave('new attribute');
  const before = new Map(initialValues.map((field) => [field.id, field]));
  const current = new Map(fields.map((field) => [keyOf(field), field]));
  const patch: (AttributeEdit | NewAttributeEdit)[] = [];
  for (const id of new Set([...before.keys(), ...current.keys()])) {
    const field = current.get(id);
    const value = field?.value.trim() || null;
    if (typeof id === 'string') {
      if (field && value) patch.push({ name: field.name, type: field.type, value });
      continue;
    }
    if (value !== (before.get(id)?.value ?? null)) patch.push({ id, value });
  }
  useReloadLoss(patch.some((edit) => pairingName('name' in edit ? edit.name : before.get(edit.id)?.name ?? current.get(edit.id)?.name ?? '')) && 'your pairing code changes');
  const used = new Set(current.keys());
  if (oneOff) used.add(SCANNED);
  const change = (field: Definition & { id?: number }, value: string | null) => {
    if (value === null) current.delete(keyOf(field));
    else current.set(keyOf(field), { ...field, value });
    setDraft({ fields: [...current.values()], creating });
  };
  const apply = (chosen: DraftAttribute[]) => {
    for (const field of chosen) current.set(keyOf(field), field);
    setDraft({ fields: [...current.values()], creating });
  };
  /** Says why the code was not filled in. */
  const scan = (field: DraftAttribute, value: string, name: string | undefined) => {
    if (!name && field.value.trim()) return 'That is not a pairing code.';
    const detected = name && choices.find((candidate) => pairingName(candidate.name) === name);
    if (!detected || keyOf(detected) === keyOf(field)) return void change(field, value);
    if (fields.some((other) => pairingName(other.name) === name && other.value)) return `${name} is already filled in.`;
    if (!field.value) current.delete(keyOf(field));
    return void change(detected, value);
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
      <label class="min-h-(--control) items-center gap-2! px-3! py-2!" title="There is a digital copy">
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
      {fields.map((field) => {
        if (oneOff && field.id === SCANNED) return null;
        const name = pairingName(field.name);
        const props = { key: keyOf(field), onChange: (value: string) => change(field, value), onRemove: () => change(field, null) };
        return name
          ? <PairingField {...props} name={name} value={field.value} offer={offer} onScan={(text, detected) => scan(field, text, detected)} />
          : <AttributeField {...props} field={field} />;
      })}
      {creating ? (
        <fieldset
          class="new-attribute mx-0 mt-4 mb-0 min-w-0 rounded-md border border-line px-4 pt-0 pb-4"
          disabled={busy}
          onKeyDown={(event) => {
            if (isEnter(event) && event.target instanceof HTMLInputElement) {
              event.preventDefault();
              void create();
            }
          }}
        >
          <legend class="px-2 font-semibold">New attribute</legend>
          <DefinitionFields draft={creating} onChange={define} />
          <Problem text={error} />
          <div class="buttons">
            <button type="button" onClick={() => define(null)}>Cancel</button>
            <button type="button" class="primary" disabled={!creating.name.trim()} onClick={create}>Create attribute</button>
          </div>
        </fieldset>
      ) : (
        <AddAttribute
          available={choices.filter((field) => !used.has(keyOf(field)) && !used.has(field.name.toLowerCase()))}
          error={problem}
          onAdd={(field) => change(field, (field.id && before.get(field.id)?.value) || '')}
          onNew={() => define(NEW_ATTRIBUTE)}
        />
      )}
    </>
  );
  const replace = (fields: DraftAttribute[]) => setDraft({ fields, creating });
  return { scanned, editor, patch, fields, definitions, apply, replace, changed: patch.length > 0 || !!creating, defining: !!creating, busy };
}

interface AttributesProps {
  thing: Thing;
  version: string;
  values: AttributeValue[];
  refresh: () => Promise<void>;
}

export function Attributes({ thing, values, version, refresh }: AttributesProps) {
  const { busy, error, run } = useAction();
  const writes = useMayWrite();
  const fields = thing.oneOffKind && !values.some(({ id }) => id === SCANNED) ? [scannedField, ...values] : values;
  if (!fields.length) return null;
  const toggle = (id: number, yes: boolean) => run(async () => {
    await api.update(thing.id, { version, attributes: [{ id, value: String(!yes) }] });
    await refresh();
  });
  const facts = fields.filter(({ name }) => !pairingName(name)).map(({ id, name, type, value }): Fact => {
    if (type === 'date') return [name, formatDate(value)];
    if (type === 'text' && /^https?:\/\/\S+$/i.test(value) && URL.canParse(value)) {
      return [name, <a href={value} rel="noreferrer" target="_blank">{value}</a>];
    }
    if (type !== 'boolean') return [name, value];
    const yes = value === 'true';
    if (!writes) return [name, yes ? 'Yes' : 'No'];
    return [name, (
      <button type="button" aria-label={name} aria-pressed={yes} disabled={busy} onClick={() => toggle(id, yes)}>
        {yes ? 'Yes' : 'No'}
      </button>
    )];
  });
  return (
    <div class="[&_.facts_div]:items-center [&_.facts_div]:wrap-anywhere [&_button]:min-w-[4.5rem]">
      <Facts facts={facts} />
      {fields.map((field) => {
        const name = pairingName(field.name);
        return name && <PairingCard key={field.id} name={name} value={field.value} />;
      })}
      <Problem text={error} />
    </div>
  );
}
