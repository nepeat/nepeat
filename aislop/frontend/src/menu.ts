const TYPED = 'input:not([type=checkbox], [type=radio]), textarea, select, [contenteditable]';

/** Moves the focus in an open menu with the arrow keys and the first letter of an entry. From anywhere else, the arrows go to its ends. */
export function moveInMenu(event: KeyboardEvent, menu: HTMLElement) {
  const { key, target } = event;
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
  if (target instanceof Element && target.closest(TYPED)) return;
  const entries = [...menu.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled)')].filter(entry => entry.getClientRects().length);
  const at = entries.indexOf(document.activeElement as HTMLElement);
  let next: HTMLElement | undefined;
  if (key.startsWith('Arrow')) {
    event.preventDefault();
    const back = key === 'ArrowUp' || key === 'ArrowLeft';
    if (at < 0) next = entries.at(back ? -1 : 0);
    else {
      const across = key === 'ArrowLeft' || key === 'ArrowRight';
      next = beside(entries, entries[at]!, back, across) ?? (across ? undefined : entries.at((at + (back ? -1 : 1)) % entries.length));
    }
  } else if (key.length === 1 && key.trim()) {
    const letter = key.toLowerCase();
    next = [...entries.slice(at + 1), ...entries.slice(0, at + 1)].find(entry => nameOf(entry).startsWith(letter));
    if (next) event.preventDefault();
  }
  next?.focus();
}

const nameOf = (entry: HTMLElement) => (entry.closest('label') ?? entry).textContent.trim().toLowerCase();

/** The nearest entry in a direction, in a menu of one or more columns. */
function beside(entries: HTMLElement[], from: HTMLElement, back: boolean, across: boolean) {
  const span = (entry: HTMLElement) => {
    const { left, right, top, bottom } = entry.getBoundingClientRect();
    return across ? { start: left, end: right, low: top, high: bottom } : { start: top, end: bottom, low: left, high: right };
  };
  const own = span(from);
  let nearest: HTMLElement | undefined;
  let least = Infinity;
  for (const entry of entries) {
    const { start, end, low, high } = span(entry);
    const distance = back ? own.start - end : start - own.end;
    if (distance > -1 && distance < least && low < own.high - 1 && high > own.low + 1) {
      nearest = entry;
      least = distance;
    }
  }
  return nearest;
}
