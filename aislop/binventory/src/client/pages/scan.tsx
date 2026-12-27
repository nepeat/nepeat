import { ThingPicker } from '../finder.js';
import { scanForHints } from '../hint-pass.js';
import { Icon } from '../icons.js';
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
          hasMatches
            ? []
            : [{ label: 'Add it as an item', run: () => navigate(`/new?serial=${encodeURIComponent(text)}`) }]
        }
      />
      <button type="button" class="hint-scan" onClick={scanForHints}>
        <Icon name="camera" /> Scan to leave a photo or note
      </button>
    </main>
  );
}
