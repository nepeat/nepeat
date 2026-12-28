import { looksLikePairing } from '../../shared/pairing.js';
import { ThingPicker } from '../finder.js';
import { navigate } from '../router.js';
import { useTitle } from '../ui.js';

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
          hasMatches || looksLikePairing(text)
            ? []
            : [{ label: 'Add it as an item', run: () => navigate(`/new?serial=${encodeURIComponent(text)}`) }]
        }
      />
    </main>
  );
}
