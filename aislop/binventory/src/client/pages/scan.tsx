import { useState } from 'preact/hooks';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { useAction } from '../hooks.js';
import { navigate } from '../router.js';
import { ScanPanel } from '../scanner.js';
import { Notice, Problem, ThingList, useTitle } from '../ui.js';

export function ScanPage() {
  useTitle('Scan');
  const { error, run } = useAction();
  const [unknown, setUnknown] = useState<string>();
  const [matches, setMatches] = useState<Thing[]>([]);

  const open = (code: string) =>
    run(async () => {
      const found = await api.scan(code);
      setUnknown(found.length === 0 ? code : undefined);
      setMatches(found);
      if (found.length === 1) navigate(`/${found[0]!.code}`);
    });

  return (
    <main>
      <h1>Scan</h1>
      <ScanPanel label="Or type a code, serial or barcode" onCode={open} />
      <Problem text={error} />
      {unknown && (
        <Notice tone="warn">
          <p>
            Nothing has the code <b>{unknown}</b>.
          </p>
          <a class="button" href={`/new?serial=${encodeURIComponent(unknown)}`}>
            Add it as an item
          </a>
        </Notice>
      )}
      {matches.length > 1 && (
        <>
          <p>More than one thing has this code.</p>
          <ThingList things={matches} />
        </>
      )}
    </main>
  );
}
