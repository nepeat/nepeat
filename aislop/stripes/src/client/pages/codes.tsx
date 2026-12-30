import { useRoute } from '../route.js';
import { Browse } from './codes-browse.js';
import { Sheet } from './codes-sheet.js';
import { Pairing } from './pairing.js';
import './codes.css';

const TABS = { '': 'All', sheet: 'Sheet', pairing: 'Pairing' };

export function Codes() {
  const [, second = '', data] = useRoute();
  const current = second in TABS ? second : '';
  return <>
    <nav class="subtabs">
      {Object.entries(TABS).map(([key, name]) => <a key={key} href={key ? `#codes/${key}` : '#codes'} aria-current={key === current ? 'page' : undefined}>{name}</a>)}
    </nav>
    {current === 'sheet' ? <Sheet data={data} /> : current === 'pairing' ? <Pairing /> : <Browse />}
  </>;
}
