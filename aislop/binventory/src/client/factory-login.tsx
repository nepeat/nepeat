import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { FactoryLogin } from '../shared/inputs.js';
import type { FactoryField } from '../shared/labels.js';
import { householdId } from './account-storage.js';
import { api } from './api.js';
import { useAction } from './hooks.js';
import { useReloadLoss } from './reload.js';
import { useOnce } from './server.js';
import { Icon } from './icons.js';
import { Field, Problem } from './ui.js';

const fields = [
  ['username', 'User name'],
  ['password', 'Password'],
  ['hostname', 'Host name'],
] as const;

const box = 'mt-4 rounded-md bg-surface print:hidden';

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
  const { data, error } = useOnce([id], () => api.factoryLogin(id));
  const [copied, setCopied] = useState<string>();
  const { run, error: failed } = useAction();
  if (!data) return error ? <Problem text={error} /> : <p role="status">Loading…</p>;
  return (
    <>
      <dl>
        {fields.map(([key, label]) => data[key] && (
          <div key={key} class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 border-t border-line py-2">
            <dt class="text-sm text-quiet">{label}</dt>
            <dd class="m-0 whitespace-pre-wrap wrap-anywhere"><code>{data[key]}</code></dd>
            <dd class="col-start-2 row-start-1 row-end-3 m-0">
              <button
                type="button"
                class="w-[5rem]"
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
    <div class={`${box} [&>:not(button)]:px-4 [&>:not(button)]:pt-0 [&>:not(button)]:pb-2`}>
      <button type="button" class="w-full justify-start bg-transparent px-4 py-2" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="key" />
        Factory login
        <span class="ml-auto text-quiet">{open ? 'Hide' : 'Show'}</span>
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
  const { data, error } = useOnce([id], id ? () => api.factoryLogin(id) : undefined);
  const [visible, setVisible] = useState(false);
  if (id && !data) return error ? <Problem text={error} /> : <p role="status">Loading…</p>;
  return (
    <div class={`factory-fields px-4 pt-3 pb-2 [&_input]:font-mono ${box}`}>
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
      <label class="mt-1 flex min-h-touch cursor-pointer items-center gap-2">
        <input type="checkbox" class="m-0 size-5 min-h-0 accent-ink" checked={visible} onChange={() => setVisible(!visible)} />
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
    <div class="relative">
      {tag}
      <button type="button" class="absolute -top-4 right-0 min-h-touch items-end gap-1 bg-transparent px-0 pt-0 pb-1 leading-[1.45rem] [&_.icon]:h-[1.45rem] [&_.icon]:w-[1.1rem] aria-expanded:[&_.icon:last-child]:rotate-90" aria-expanded={open} onClick={() => setOpen(!open)}>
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
