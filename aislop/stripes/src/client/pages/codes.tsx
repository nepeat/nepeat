import { useRoute } from '../route.js';
import { Subtabs } from '../subtabs.js';
import { Browse } from './codes-browse.js';
import { Sheet } from './codes-sheet.js';
import { Pairing } from './pairing.js';
import './codes.css';

const TABS = { '': 'All', sheet: 'Sheet', pairing: 'Pairing' };

export function Codes() {
  const [, second = '', data] = useRoute();
  const current = second in TABS ? second : '';
  return <div class="view codes-view">
    <Subtabs current={current} tabs={Object.entries(TABS).map(([key, name]) => [key, name, key ? `#codes/${key}` : '#codes'])} />
    {current === 'sheet' ? <Sheet data={data} /> : current === 'pairing' ? <Pairing /> : <Browse />}
  </div>;
}
