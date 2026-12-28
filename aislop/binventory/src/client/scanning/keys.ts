import { completeCode } from '../../shared/codes.js';
import { printerAddress, STICKER_CODE } from '../../shared/printers.js';
import { cleanScannerCode } from './codes.js';
import type { Report } from './types.js';

const LONGEST_GAP = 150;
const GIVE_UP_AFTER = 300;
const SAME_LABEL_WITHIN = 1000;
const MODIFIERS = ['Shift', 'CapsLock', 'Control', 'Alt', 'AltGraph', 'Meta'];
const NOT_TEXT = ['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit'];

/** Characters that arrived too close together to be typed by hand. */
interface Burst {
  text: string;
  startedAt: number;
  lastAt: number;
  /** Set once the keys are certainly a scan and are kept from the page. */
  isTaken: boolean;
  putBack: () => void;
}

const recent = new Map<string, { code: string; at: number }>();
let sticker: { code: string; at: number } | undefined;

/**
 * A scanner that reads all it sees sends every code of a label, one after the other. Only the first one counts, also
 * when the page has changed in between. The same code twice is two scans.
 */
function isRestOfLabel(code: string, { startedAt, lastAt }: Burst, printer: boolean): boolean {
  const previous = sticker;
  sticker = undefined;
  if (printer && (STICKER_CODE.test(code) || printerAddress(code))) {
    sticker = { code: code.toLowerCase(), at: lastAt };
  } else if (previous && startedAt - previous.at < SAME_LABEL_WITHIN && code.toLowerCase() === previous.code) {
    return true;
  }
  const key = completeCode(code);
  if (!key) return false;
  for (const [id, scan] of recent) if (startedAt - scan.at >= SAME_LABEL_WITHIN) recent.delete(id);
  const before = recent.get(key);
  recent.set(key, { code, at: lastAt });
  return !!before && code !== before.code;
}

const isTextField = (target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement =>
  target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !NOT_TEXT.includes(target.type));

function rememberField(target: EventTarget | null): () => void {
  if (!isTextField(target)) return () => undefined;
  const { value, selectionStart, selectionEnd } = target;
  return () => {
    if (target.value === value) return;
    target.value = value;
    if (selectionStart !== null) target.setSelectionRange(selectionStart, selectionEnd);
    target.dispatchEvent(new Event('input', { bubbles: true }));
  };
}

/** Certain even without a closing Enter. Nobody types this many keys this fast. */
function isCertainlyScan({ text, startedAt, lastAt }: Burst): boolean {
  const pace = (lastAt - startedAt) / (text.length - 1);
  return (text.length >= 6 && pace <= 30) || (text.length >= 12 && pace <= 60);
}

function endsLikeScan({ text, startedAt }: Burst, endedAt: number): boolean {
  return text.length >= 4 && (endedAt - startedAt) / text.length <= 60;
}

/**
 * Listens on the whole page for a scanner that works as a keyboard. Typing goes
 * through untouched. A scan is taken out of whatever field had the focus, and
 * its Enter does not submit a form or press a button.
 */
export function listenForScans(report: Report, dialog?: HTMLDialogElement | null, printer = false): () => void {
  let burst: Burst | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const finish = () => {
    clearTimeout(timer);
    const finished = burst;
    burst = undefined;
    if (!finished?.isTaken) return;
    const code = cleanScannerCode(finished.text);
    if (code && !isRestOfLabel(code, finished, printer)) report([code]);
  };
  const take = (scan: Burst) => {
    if (scan.isTaken) return;
    scan.isTaken = true;
    scan.putBack();
  };
  const block = (event: KeyboardEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const onKey = (event: KeyboardEvent) => {
    // The page behind a dialog must not take a scan that is meant for the dialog.
    const { key, target, timeStamp: now } = event;
    if (dialog ? !(target instanceof Element && target.closest('dialog[open]') === dialog) : document.querySelector('dialog[open]')) {
      clearTimeout(timer);
      burst = undefined;
      return;
    }
    if (MODIFIERS.includes(key)) return;
    if (burst && now - burst.lastAt > LONGEST_GAP) finish();

    if (key === 'Enter' || key === 'Tab') {
      if (burst && (burst.isTaken || endsLikeScan(burst, now))) {
        block(event);
        take(burst);
      }
      return finish();
    }
    const isCharacter = key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey;
    if (!isCharacter || event.repeat || event.isComposing) return finish();

    const isFirst = !burst;
    burst ??= { text: '', startedAt: now, lastAt: now, isTaken: false, putBack: rememberField(target) };
    burst.text += key;
    burst.lastAt = now;
    if (isCertainlyScan(burst)) take(burst);
    if (burst.isTaken || (!isFirst && !isTextField(target))) block(event);
    clearTimeout(timer);
    timer = setTimeout(finish, GIVE_UP_AFTER);
  };

  addEventListener('keydown', onKey, { capture: true });
  return () => {
    clearTimeout(timer);
    removeEventListener('keydown', onKey, { capture: true });
  };
}
