import { useState } from 'preact/hooks';
import { FIELD_NAMES, type ScriptInput, type Trial } from '../../shared/scripts.js';
import { api } from '../api.js';
import { useAction, useLoad } from '../hooks.js';
import { navigate } from '../router.js';
import { Field, Notice, Problem, useTitle } from '../ui.js';

const EXAMPLE = {
  name: '',
  source: `const serial = codes.find((code) => code.text.startsWith('SN:'));
if (!serial) return null;
return {
  vendor: 'Example',
  serialNumber: serial.text.slice(3),
};`,
  sample: 'SN:0012345\nPN:EX-100',
  enabled: true,
};

export function ScriptsPage() {
  useTitle('Barcode scripts');
  const { data: scripts, error } = useLoad(api.scripts, []);
  return (
    <main>
      <h1>Barcode scripts</h1>
      <p>A script tells binventory what the barcodes on a label mean. Everyone here shares them.</p>
      <Problem text={error} />
      {scripts && scripts.length > 0 && (
        <ul class="lists">
          {scripts.map(({ id, name, enabled }) => (
            <li key={id}>
              <a href={`/scripts/${id}`}>
                <span>{name}</span>
                {!enabled && <span class="badge">Off</span>}
              </a>
            </li>
          ))}
        </ul>
      )}
      {scripts?.length === 0 && <p class="empty">There are no scripts yet.</p>}
      <a class="button wide" href="/scripts/new">
        Write a script
      </a>
    </main>
  );
}

export function ScriptPage({ id }: { id: number | null }) {
  const { data, error } = useLoad(async () => (id ? api.script(id) : EXAMPLE), [id]);
  useTitle(id ? `Script ${data?.name ?? ''}` : 'New script');
  if (!data) return <main>{error && <Problem text={error} />}</main>;
  return <Editor id={id} initial={data} />;
}

function TrialResult({ trial }: { trial: Trial }) {
  if ('problem' in trial) return <Problem text={trial.problem} />;
  if (trial.findings.length === 0) return <Notice tone="warn">The script found nothing in these barcodes.</Notice>;
  return (
    <Notice tone="good">
      <dl class="facts">
        {trial.findings.map(({ field, value }) => (
          <div key={`${field} ${value}`}>
            <dt>{FIELD_NAMES[field]}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </Notice>
  );
}

function Editor({ id, initial }: { id: number | null; initial: Required<ScriptInput> }) {
  const [{ name, source, sample, enabled }, setDraft] = useState(initial);
  const [trial, setTrial] = useState<Trial>();
  const { busy, error, run } = useAction();
  const draft = { name, source, sample, enabled };
  const change = (part: Partial<typeof draft>) => setDraft({ ...draft, ...part });
  const changeCode = (part: Partial<typeof draft>) => {
    change(part);
    setTrial(undefined);
  };

  const save = () =>
    run(async () => {
      if (id) await api.updateScript(id, draft);
      else await api.createScript(draft);
      navigate('/scripts', { replace: true });
    });
  const remove = () => {
    if (!id || !confirm(`Delete the script ${initial.name}?`)) return;
    void run(async () => {
      await api.removeScript(id);
      navigate('/scripts', { replace: true });
    });
  };

  return (
    <main>
      <h1>{id ? initial.name : 'New script'}</h1>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Field label="Name">
          <input
            type="text"
            required
            maxLength={80}
            autocomplete="off"
            value={name}
            onInput={(event) => change({ name: event.currentTarget.value })}
          />
        </Field>
        <Field label="Script" hint="JavaScript. It has no access to the network, files or your inventory.">
          <textarea
            class="code"
            rows={12}
            required
            spellcheck={false}
            autocapitalize="off"
            autocomplete="off"
            value={source}
            onInput={(event) => changeCode({ source: event.currentTarget.value })}
          />
        </Field>
        <details>
          <summary>How to write one</summary>
          <p>
            <b>codes</b> is a list of every barcode on the label. Each has a <b>text</b> and a <b>format</b>, such as
            Code128. Return null if the label is not one the script knows.
          </p>
          <p>Otherwise return an object with any of these fields. Each is text, or a list of texts.</p>
          <ul>
            {Object.entries(FIELD_NAMES).map(([field, label]) => (
              <li key={field}>
                <b>{field}</b>: {label}
              </li>
            ))}
          </ul>
        </details>
        <Field label="Barcodes to try it on" hint="One on each line. Start a line with “DataMatrix: ” or another format if the script looks at it.">
          <textarea
            class="code"
            rows={4}
            spellcheck={false}
            autocapitalize="off"
            autocomplete="off"
            value={sample}
            onInput={(event) => changeCode({ sample: event.currentTarget.value })}
          />
        </Field>
        <button
          type="button"
          class="wide"
          disabled={busy}
          onClick={() => run(async () => setTrial(await api.tryScript({ source, sample })))}
        >
          Try it
        </button>
        {trial && <TrialResult trial={trial} />}
        <ul class="ticks">
          <li>
            <label>
              <input type="checkbox" checked={enabled} onChange={() => change({ enabled: !enabled })} />
              <span>Use this script on new labels</span>
            </label>
          </li>
        </ul>
        <Problem text={error} />
        <button type="submit" class="primary wide" disabled={busy}>
          Save
        </button>
        {id && (
          <button type="button" class="danger wide" disabled={busy} onClick={remove}>
            Delete
          </button>
        )}
      </form>
    </main>
  );
}
