import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { FactoryLogin } from '../shared/inputs.js';
import type { FactoryField } from '../shared/labels.js';
import { householdId } from './account-storage.js';
import { api } from './api.js';
import { useAction, useLoad } from './hooks.js';
import { useReloadLoss } from './reload.js';
import { Icon } from './icons.js';
import { Field, Problem } from './ui.js';

const fields = [
  ['username', 'User name'],
  ['password', 'Password'],
  ['hostname', 'Host name'],
] as const;

const keys = { factoryUsername: 'username', factoryPassword: 'password', factoryHostname: 'hostname' } as const;

function useDisclosure() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const hide = () => setOpen(false);
    const onChange = () => {
      if (document.hidden) hide();
    };
    addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', onChange);
    return () => {
      removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', onChange);
    };
  }, []);
  return { open, setOpen };
}

function LoginValues({ id }: { id: string }) {
  const { data, error } = useLoad(() => api.factoryLogin(id), [id]);
  const [copied, setCopied] = useState<string>();
  const { run, error: failed } = useAction();
  if (!data) return error ? <Problem text={error} /> : <p role="status">Loading…</p>;
  return (
    <>
      <dl>
        {fields.map(([key, label]) => data[key] && (
          <div key={key}>
            <dt>{label}</dt>
            <dd><code>{data[key]}</code></dd>
            <dd>
              <button
                type="button"
                aria-label={`Copy ${label.toLowerCase()}`}
                onClick={() => run(async () => {
                  await navigator.clipboard.writeText(data[key]);
                  setCopied(key);
                })}
              >
                {copied === key ? 'Copied' : 'Copy'}
              </button>
            </dd>
          </div>
        ))}
      </dl>
      {failed && <Problem text="Could not copy. Select the text and copy it instead." />}
    </>
  );
}

export function FactoryLoginPanel({ id }: { id: string }) {
  const { open, setOpen } = useDisclosure();
  return (
    <div class="factory-login">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="key" />
        Factory login
        <span>{open ? 'Hide' : 'Show'}</span>
      </button>
      {open && <LoginValues id={id} />}
    </div>
  );
}

interface EditorProps {
  id: string | undefined;
  changes: Partial<FactoryLogin>;
  onChange: (changes: Partial<FactoryLogin>) => void;
  sticker: ComponentChildren;
}

function LoginFields({ id, changes, onChange, sticker }: EditorProps) {
  const { data, error } = useLoad(async () => id ? api.factoryLogin(id) : null, [id]);
  const [visible, setVisible] = useState(false);
  if (id && !data) return error ? <Problem text={error} /> : <p role="status">Loading…</p>;
  return (
    <div class="factory-fields">
      <small>Only for the defaults on the label. Anyone signed in can see them.</small>
      {sticker}
      {fields.map(([key, label]) => (
        <Field key={key} label={key === 'hostname' ? 'Host name (DNS name)' : label}>
          <input
            {...(key === 'password' && !visible ? { type: 'password' as const } : { type: 'text' as const })}
            autocomplete={key === 'password' ? 'new-password' : 'off'}
            autocapitalize="none"
            autocorrect="off"
            spellcheck={false}
            maxLength={200}
            value={changes[key] ?? data?.[key] ?? ''}
            onInput={(event) => onChange({ ...changes, [key]: event.currentTarget.value })}
          />
        </Field>
      ))}
      <label class="show-password">
        <input type="checkbox" checked={visible} onChange={() => setVisible(!visible)} />
        Show password
      </label>
    </div>
  );
}

export function useFactoryFields(id?: string) {
  const { open, setOpen } = useDisclosure();
  const [changes, setChanges] = useState<Partial<FactoryLogin>>({});
  const changed = Object.keys(changes).length > 0;
  useReloadLoss(changed && (!!id || Object.values(changes).some(Boolean)) && 'your factory login changes');
  const enabled = householdId === undefined || householdId === '1';
  const editor = (tag: ComponentChildren, sticker: ComponentChildren) => !enabled ? tag : (
    <div class="factory-option">
      {tag}
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="key" />
        {id ? 'Edit factory login' : 'Factory login'}
        <Icon name="chevron" />
      </button>
      {open && <LoginFields id={id} changes={changes} onChange={setChanges} sticker={sticker} />}
    </div>
  );
  const contentOf = (field: FactoryField) => changes[keys[field]];
  const decide = (field: FactoryField, value: string, before: string | undefined, wanted: boolean) => {
    const key = keys[field];
    setChanges((previous) => {
      if (wanted) return { ...previous, [key]: value };
      if (previous[key] !== value) return previous;
      const next = { ...previous };
      if (before === undefined) delete next[key];
      else next[key] = before;
      return next;
    });
  };
  return { editor, enabled, changed, hasSaved: Boolean(id), contentOf, decide, patch: changed ? { factoryLogin: changes } : {} };
}
