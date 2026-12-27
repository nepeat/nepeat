/** Where a line gets cut off, a name and its tag are two boxes, and browsers copy a line break between those. */
const BREAK_BEFORE_TAG = /\n(?=#[a-z\d]{6}(?![a-z\d]))/g;

/** Copies a name with its tag as it reads, as in "Sleepy Walrus#k7f3qx". What is copied from a field stays as it is. */
export function joinCopiedTags() {
  addEventListener('copy', (event) => {
    if (event.defaultPrevented || document.activeElement?.matches('input, textarea')) return;
    const text = getSelection()?.toString() ?? '';
    const joined = text.replace(BREAK_BEFORE_TAG, '');
    if (joined === text) return;
    event.clipboardData?.setData('text/plain', joined);
    event.preventDefault();
  });
}
