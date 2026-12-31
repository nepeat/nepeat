import type { ComponentChildren } from 'preact';
import { useContext, useLayoutEffect, useState } from 'preact/hooks';
import { ask, Dialog } from './dialog.js';
import { reloadPage } from './hooks.js';
import { Icon } from './icons.js';
import { unsentLabels } from './printing/new-label.js';
import { keepDrafts, photoLoss, reloadChanges, reloadRisks, RequestReload } from './reload.js';
import { canGoBack, goBack } from './router.js';
import { hasUnsavedTaps } from './tally.js';
import { unfinishedPairing, unfinishedPhotoCount } from './unfinished.js';
import { useStandalone } from './wide/use-wide.js';

export function BackButton() {
  if (!useStandalone()) return null;
  return (
    <button type="button" class="back" disabled={!canGoBack()} onClick={goBack}>
      <Icon name="back" />
      Back
    </button>
  );
}

function warning(leaving = false) {
  const { lost, sent } = reloadRisks();
  const photos = photoLoss(unfinishedPhotoCount(), 'Add');
  if (photos) lost.add(photos);
  if (unfinishedPairing()) lost.add('your pairing code changes');
  if (hasUnsavedTaps()) sent.add('your Take and Stow changes');
  const labels = unsentLabels();
  if (labels.sending) sent.add('your labels');
  if (labels.failed) lost.add('the option to retry unsent labels');
  const list = new Intl.ListFormat('en');
  const loss = list.format(lost);
  const messages = [];
  if (loss) messages.push(`${loss[0]!.toUpperCase()}${loss.slice(1)} would be lost.`);
  if (sent.size) messages.push(`If you ${leaving ? 'leave' : 'reload'} now, ${list.format(sent)} may not arrive.`);
  return messages.join(' ');
}

/** Another household is another load of the app, so this asks first when that would lose something. */
export async function openHousehold(address: string, name = 'the other household', prepare?: () => Promise<void>) {
  const note = warning(true);
  if (note && !await ask({ question: `Open ${name}?`, note, yes: 'Open anyway', no: 'Keep working' })) return;
  await prepare?.();
  keepDrafts();
  location.assign(address);
}

export function UpdateButton({ available }: { available: boolean }) {
  const reload = useContext(RequestReload);
  return (
    <button type="button" class={available ? 'update bg-label whitespace-nowrap text-on-label' : 'reload'} onClick={() => reload(available)}>
      <Icon name="update" />
      {available ? 'Update binventory' : 'Reload'}
    </button>
  );
}

export function Reloads({ children }: { children: ComponentChildren }) {
  const [asking, setAsking] = useState<'update' | 'reload'>();
  const request = (update: boolean) => {
    if (update) setAsking('update');
    else if (warning()) setAsking('reload');
    else reloadPage();
  };
  return (
    <RequestReload.Provider value={request}>
      {children}
      {asking && <ReloadDialog update={asking === 'update'} onClose={() => setAsking(undefined)} />}
    </RequestReload.Provider>
  );
}

function ReloadDialog({ update, onClose }: { update: boolean; onClose: () => void }) {
  const [message, setMessage] = useState(warning);
  useLayoutEffect(() => {
    const refresh = () => setMessage(warning());
    reloadChanges.addEventListener('change', refresh);
    refresh();
    return () => reloadChanges.removeEventListener('change', refresh);
  }, []);
  const reload = () => {
    const now = warning();
    if (now && now !== message) return setMessage(now);
    reloadPage();
  };
  return (
    <Dialog title={update ? 'Update available' : 'Reload binventory?'} onClose={onClose} focusNothing>
      {(close) => (
        <>
          <p aria-live="polite">{message || (update ? 'Reload this page to use the new version of binventory.' : 'Reload this page?')}</p>
          <div class="buttons sticky">
            <button type="button" onClick={close}>{message ? 'Keep working' : 'Later'}</button>
            <button key={message ? 'anyway' : 'reload'} type="button" class={message ? 'danger' : 'primary'} onClick={reload}>
              {message ? 'Reload anyway' : 'Reload'}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
