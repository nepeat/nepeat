import { containsPairing } from '../../shared/pairing.js';
import { ThingPicker } from '../finder.js';
import { addFromScan, navigate } from '../router.js';
import { useTitle } from '../ui.js';
import { mayWrite } from '../rights.js';

export function ScanPage() {
  useTitle('Scan');
  return (
    <main>
      <h1>Scan</h1>
      <ThingPicker
        camera
        clearable
        canTake
        label="Code, name or serial"
        onPick={(thing) => navigate(`/${thing.code}`)}
        additions={(text, hasMatches) =>
          hasMatches || !mayWrite() || containsPairing(text)
            ? []
            : [{ label: 'Add it as an item', run: () => navigate(addFromScan(text)) }]
        }
      />
    </main>
  );
}
