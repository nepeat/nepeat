import { useState } from 'preact/hooks';
import { api } from './api.js';
import { useAction } from './hooks.js';
import { useOnce } from './server.js';
import { confirmedLabelOf, forgetLabel, rememberProposal } from './label-follow-up.js';
import { navigate } from './router.js';
import { Notice, Problem } from './ui.js';

/** After Claude had to read a label, offers to have it write a script for the next one. */
export function ScriptOffer({ thing }: { thing: string }) {
  const [label, setLabel] = useState(() => confirmedLabelOf(thing));
  const [hasFailed, setFailed] = useState(false);
  const { busy, error, run } = useAction();
  const known = label?.usedClaude && {
    codes: label.codes.map(({ text, format }) => ({ text, format })),
    values: label.values,
  };
  const { data: offer } = useOnce(['script offer', label], known && (() => api.wouldScriptHelp(known)));
  if (!known || !offer?.isUseful) return null;

  const write = () =>
    run(async () => {
      setFailed(false);
      const { proposal } = await api.writeScript(known);
      if (!proposal) return setFailed(true);
      rememberProposal(thing, proposal);
      navigate(`/scripts/new?for=${thing}`);
    });
  const decline = () => {
    forgetLabel();
    setLabel(undefined);
  };

  return (
    <Notice tone="good">
      <p>
        <b>Read the next label like this without Claude?</b>
      </p>
      <p>
        Claude can write a barcode script from this label. It gets the barcodes and the values you confirmed. You see the
        script before it is saved.
      </p>
      {hasFailed && <p>Claude found no script that works for this label.</p>}
      <Problem text={error} />
      <div class="buttons">
        <button type="button" class="primary" disabled={busy} onClick={write}>
          {busy ? 'Writing the script…' : hasFailed ? 'Try again' : 'Write a script'}
        </button>
        <button type="button" disabled={busy} onClick={decline}>
          No thanks
        </button>
      </div>
    </Notice>
  );
}
