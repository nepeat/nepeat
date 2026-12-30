import { useEffect, useRef, useState } from 'preact/hooks';
import { FIELD_NAMES, type ScriptField, type ScriptInput, type Trial } from '../../shared/scripts.js';
import { api } from '../api.js';
import { ask } from '../dialog.js';
import { messageOf, useAction } from '../hooks.js';
import { queries, useOnce, useServer } from '../server.js';
import { useReloadLoss } from '../reload.js';
import { forgetLabel, proposalFor } from '../label-follow-up.js';
import { loadPart } from '../parts.js';
import { navigate } from '../router.js';
import type { Mistake } from '../script-check.js';
import { Field, Notice, PendingPage, Problem, Section, useTitle } from '../ui.js';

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

const FIELD_NOTES: Record<ScriptField, string> = {
  serialNumber: 'The number of this one unit, from its maker.',
  assetTag: 'The number of this one unit from its owner, often on a sticker of its own.',
  partNumber: 'Says which product it is. A label can have several.',
  vendor: 'Who made it.',
  identifier: 'Any other number that only this unit has, such as a MAC address.',
  name: 'What to call the product.',
  model: 'The name or number of the model.',
};

export function ScriptsPage() {
  useTitle('Barcode scripts');
  const { data: scripts, error } = useServer(queries.scripts);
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

/** With a thing, shows the script that Claude wrote for its label. */
export function ScriptPage({ id, thing }: { id: number | null; thing: string | null }) {
  const proposal = proposalFor(thing);
  const { data, error } = useOnce(['script', id], async () => {
    const [script, { ScriptEditor }] = await Promise.all([
      id ? api.script(id) : { ...EXAMPLE, ...proposal },
      loadPart(() => import('../script-editor.js')),
    ]);
    return { ...script, ScriptEditor };
  });
  useTitle(id ? `Script ${data?.name ?? ''}` : 'New script');
  if (!data) return <PendingPage error={error} />;
  const { ScriptEditor, ...initial } = data;
  return <Editor id={id} initial={initial} writtenFor={proposal ? thing : null} ScriptEditor={ScriptEditor} />;
}

type Attempt = Trial | { error: string };

function TrialResult({ trial }: { trial: Attempt }) {
  if ('error' in trial) return <Problem text={trial.error} reveal />;
  if ('problem' in trial) return <Problem text={trial.line ? `Line ${trial.line}: ${trial.problem}` : trial.problem} />;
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

const Reference = () => (
  <Section title="What a script gets and returns">
    <div>
      <p>
        <code>codes</code> is a list of every barcode on the label, in no fixed order.
      </p>
      <pre class="my-2 rounded-md bg-fill px-3 py-2 whitespace-pre-wrap">{'codes: { text: string, format: string }[]'}</pre>
      <p>
        The format is <code>Code128</code>, <code>Code39</code>, <code>DataMatrix</code>, <code>QRCode</code>,{' '}
        <code>Aztec</code>, <code>UPCA</code>, <code>UPCE</code>, <code>EAN13</code> or <code>EAN8</code>.
      </p>
      <p>
        Return <code>null</code> if the script does not know this label. Otherwise return an object with any of these
        fields:
      </p>
      <dl>
        {Object.entries(FIELD_NOTES).map(([field, note]) => (
          <div key={field} class="border-b border-line pt-2 pb-3">
            <dt class="flex flex-wrap justify-between gap-x-4">
              <code>{field}</code>
              <code class="text-quiet">string | string[]</code>
            </dt>
            <dd class="m-0">{note}</dd>
          </div>
        ))}
      </dl>
      <p>
        <small>
          At most 20 values of up to 200 characters. A field that is null, undefined or empty is left out. Numbers have to
          be text, so that leading zeros stay.
        </small>
      </p>
    </div>
  </Section>
);

interface EditorProps {
  id: number | null;
  initial: Required<ScriptInput>;
  writtenFor: string | null;
  ScriptEditor: typeof import('../script-editor.js').ScriptEditor;
}

function Editor({ id, initial, writtenFor, ScriptEditor }: EditorProps) {
  const [{ name, source, sample, enabled }, setDraft] = useState(initial);
  const [trial, setTrial] = useState<Attempt>();
  const revision = useRef(0);
  const [mistakes, setMistakes] = useState<Mistake[]>([]);
  const { busy, error, run } = useAction();
  const draft = { name, source, sample, enabled };
  const changed = name !== initial.name || source !== initial.source || sample !== initial.sample || enabled !== initial.enabled;
  useReloadLoss(changed && 'your changes to the barcode script');
  const change = (part: Partial<typeof draft>) => setDraft({ ...draft, ...part });
  const changeCode = (part: Partial<typeof draft>) => {
    revision.current++;
    change(part);
    setTrial(undefined);
  };

  const test = () =>
    run(async () => {
      const started = revision.current;
      setTrial(undefined);
      const result = await api.tryScript({ source, sample }).catch((failure: unknown) => ({ error: messageOf(failure) }));
      if (started === revision.current) setTrial(result);
    });
  useEffect(() => {
    if (writtenFor) void test();
  }, []);

  const save = () =>
    run(async () => {
      if (id) await api.updateScript(id, draft, initial);
      else await api.createScript(draft);
      if (writtenFor) forgetLabel();
      navigate(writtenFor ? `/${writtenFor}` : '/scripts', { replace: true });
    });
  const remove = async () => {
    if (!id || !(await ask({ question: `Delete the script ${initial.name}?`, yes: 'Delete' }))) return;
    void run(async () => {
      await api.removeScript(id, initial);
      navigate('/scripts', { replace: true });
    });
  };

  return (
    <main>
      <h1>{id ? initial.name : 'New script'}</h1>
      {writtenFor && (
        <Notice tone="warn">
          <p>Claude wrote this script and it is not saved yet. Check what it finds, change what you like, then save it.</p>
          <a href={`/${writtenFor}`}>Back without saving</a>
        </Notice>
      )}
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
        <div class="field">
          <span>Script</span>
          <ScriptEditor
            label="Script"
            initial={initial.source}
            failure={trial && 'problem' in trial ? trial : undefined}
            onChange={(source) => changeCode({ source })}
            onCheck={setMistakes}
          />
          {mistakes[0] ? (
            <small class="text-bad" role="status">
              Line {mistakes[0].line}: {mistakes[0].message}
            </small>
          ) : (
            <small>JavaScript. It has no access to the network, files or your inventory.</small>
          )}
        </div>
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
          onClick={test}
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
        <Problem text={error} reveal />
        <button type="submit" class="primary wide" disabled={busy}>
          Save
        </button>
        {id && (
          <button type="button" class="danger wide" disabled={busy} onClick={remove}>
            Delete
          </button>
        )}
      </form>
      <Reference />
    </main>
  );
}
