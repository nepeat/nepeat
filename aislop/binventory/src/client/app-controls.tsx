import { isListOnly, viewOf } from '../shared/addresses.js';
import { Dialog } from './dialog.js';
import { isBusy, reloadPage } from './hooks.js';
import { Icon } from './icons.js';
import { hasUnsentLabels } from './printing/new-label.js';
import { canGoBack, goBack } from './router.js';
import { hasUnsavedTaps } from './tally.js';
import { hasUnfinishedPhotos } from './unfinished.js';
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

function reasonToWait() {
  const view = viewOf(new URL(location.href));
  if (!isListOnly(view) || view.name === 'queue' || (view.name === 'list' && view.list === 'dates')) {
    return 'Finish here first. Then update from Find on your phone or Home on your computer.';
  }
  if (hasUnfinishedPhotos()) return 'Finish adding the photos in Add first. They would be lost on reload.';
  if (hasUnsavedTaps()) return 'Wait for Take and Stow to save. If a save failed, try it again first.';
  if (hasUnsentLabels()) return 'Wait until the labels are sent. If that failed, try it again or forget them first.';
  if (isBusy()) return 'Something is still being saved. Open this again when it is done.';
  return null;
}

export function UpdateButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" class="update" onClick={onClick}>
      <Icon name="update" />
      Update binventory
    </button>
  );
}

export function UpdateDialog({ onClose }: { onClose: () => void }) {
  const reason = reasonToWait();
  return (
    <Dialog title="Update available" onClose={onClose}>
      {(close) => (
        <>
          <p>{reason ?? 'Reload this page to use the new version of binventory.'}</p>
          <div class="buttons sticky">
            <button type="button" onClick={close}>{reason ? 'Keep working' : 'Later'}</button>
            {!reason && <button type="button" class="primary" onClick={reloadPage}>Reload</button>}
          </div>
        </>
      )}
    </Dialog>
  );
}
