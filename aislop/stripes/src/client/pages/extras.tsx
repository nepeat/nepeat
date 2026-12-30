import type { ComponentType } from 'preact';
import { Subtabs } from '../subtabs.js';
import { Lights } from '../extras/lights.js';
import { Tunes } from '../extras/tunes.js';
import { Dex } from '../extras/dex.js';
import { Race } from '../extras/race.js';
import { Count } from '../extras/count.js';
import { Reader } from '../extras/reader.js';
import { useRoute } from '../route.js';

const EXTRAS: Record<string, { name: string; Extra: ComponentType }> = {
  tunes: { name: 'Tunes', Extra: Tunes },
  lights: { name: 'Lights', Extra: Lights },
  dex: { name: 'Stripedex', Extra: Dex },
  race: { name: 'Race', Extra: Race },
  count: { name: 'Count', Extra: Count },
  reader: { name: 'Inside a code', Extra: Reader },
};

export function Extras() {
  const [, second = ''] = useRoute();
  const current = second in EXTRAS ? second : 'tunes';
  const { Extra } = EXTRAS[current]!;
  return <>
    <Subtabs current={current} tabs={Object.entries(EXTRAS).map(([key, { name }]) => [key, name, `#extras/${key}`])} />
    <Extra />
  </>;
}
