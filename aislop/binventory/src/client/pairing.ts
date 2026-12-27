const PAIRING = 'binventory:printer-pairing';

function readFragment() {
  const code = /^#pair=([A-HJKMNP-Z2-9]{12})$/i.exec(location.hash)?.[1];
  if (code) history.replaceState(history.state, '', location.pathname + location.search);
  return code;
}

export function beforeLogin() {
  if (location.pathname !== '/printer') return;
  const code = readFragment();
  if (!code) return;
  try {
    sessionStorage.setItem(PAIRING, code);
  } catch {}
}

export function takeCode() {
  const code = readFragment();
  try {
    const pending = sessionStorage.getItem(PAIRING);
    sessionStorage.removeItem(PAIRING);
    return code ?? pending;
  } catch {
    return code;
  }
}
