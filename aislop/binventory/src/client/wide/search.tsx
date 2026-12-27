import type { RefObject } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { isBrowsing, searchAddress } from '../../shared/addresses.js';
import { completeCode, isPartOfCode, parsePartialCode, readId } from '../../shared/codes.js';
import { settle } from '../../shared/match.js';
import { api } from '../api.js';
import { SEARCH_AFTER } from '../finder.js';
import { messageOf } from '../hooks.js';
import { Icon } from '../icons.js';
import { currentVisit, navigate } from '../router.js';
import { cleanCode } from '../scanning/codes.js';
import { useDelivery } from '../scanning/delivery.js';
import { listenForScans } from '../scanning/keys.js';
import { claimFocus } from './keys.js';
import { orderedSearch } from './order.js';

export function SearchField({ url, field }: { url: URL; field: RefObject<HTMLInputElement | null> }) {
  const query = url.searchParams.get('q') ?? '';
  const [text, setText] = useState(query);
  const [error, setError] = useState<string>();
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const attempt = useRef(0);
  const shown = useRef('');

  const cancel = () => {
    clearTimeout(waiting.current);
    attempt.current++;
  };
  useLayoutEffect(() => {
    const isOwn = shown.current === url.href;
    shown.current = '';
    if (!isOwn) setText(query);
    setError(undefined);
    return cancel;
  }, [url.href, currentVisit()]);

  const show = (wanted: string) => {
    if (!wanted.trim() && !query) return;
    shown.current = new URL(searchAddress(wanted), url).href;
    navigate(searchAddress(wanted), { replace: url.pathname === '/' && query !== '' });
  };
  const type = (typed: string) => {
    cancel();
    setText(typed);
    setError(undefined);
    waiting.current = setTimeout(() => show(typed), SEARCH_AFTER);
  };
  const open = async (typed: string, scanned = false) => {
    cancel();
    setError(undefined);
    const mine = attempt.current;
    const wanted = scanned ? typed : cleanCode(typed);
    if (!wanted) return;
    try {
      const isComplete = completeCode(wanted, location.host) !== null || readId(wanted) !== null;
      const part = isComplete ? null : parsePartialCode(wanted, { scanned });
      const exact = part?.isCertain ? [] : await api.scan(wanted);
      if (mine !== attempt.current) return;
      const matches = exact.length ? [] : await api.search(wanted, scanned);
      if (mine !== attempt.current) return;
      const only = part?.isCertain ? settle(wanted, matches, { scanned, host: location.host }) : exact.length === 1 ? exact[0] : null;
      if (only) {
        setText('');
        return navigate(`/${only.code}`);
      }
      // A part of a code never opens anything by itself.
      const isPart = part && (part.isCertain || matches.some((thing) => isPartOfCode(part, thing)));
      const best = !isPart && (scanned ? matches : orderedSearch(matches))[0];
      setText(wanted);
      if (best || exact.length > 1) claimFocus();
      navigate(best ? `/${best.code}?q=${encodeURIComponent(wanted)}` : searchAddress(wanted));
    } catch (failure) {
      if (mine === attempt.current) setError(messageOf(failure));
    }
  };

  const [report] = useDelivery((code) => open(code, true));
  const isListening = isBrowsing(url);
  useLayoutEffect(() => (isListening ? listenForScans(report) : undefined), [isListening, report]);

  return (
    <form
      class="bar-search"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        void open(field.current?.value ?? text);
      }}
    >
      <Icon name="find" />
      <input
        ref={field}
        type="search"
        aria-label="Search"
        aria-keyshortcuts="/"
        placeholder="Name, serial, tag or bin code"
        value={text}
        autocomplete="off"
        spellcheck={false}
        onInput={(event) => type(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          cancel();
          setText(query);
          event.currentTarget.blur();
        }}
      />
      <kbd aria-hidden="true">/</kbd>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
