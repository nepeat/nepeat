import type { RefObject } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { isBrowsing } from '../../shared/addresses.js';
import { SEARCH_AFTER } from '../finder.js';
import { messageOf } from '../hooks.js';
import { Icon } from '../icons.js';
import { currentVisit, navigate, searchLink } from '../router.js';
import { cleanCode } from '../scanning/codes.js';
import { useDelivery } from '../scanning/delivery.js';
import { listenForScans } from '../scanning/keys.js';
import { destinationOf, openLabel } from '../scanning/open.js';
import { claimFocus } from './keys.js';
import { bestMatch } from './order.js';

export function SearchField({ url, field }: { url: URL; field: RefObject<HTMLInputElement | null> }) {
  const query = url.pathname === '/tags' ? '' : url.searchParams.get('q') ?? '';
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
    const address = searchLink(wanted.trim());
    shown.current = new URL(address, url).href;
    navigate(address, { replace: url.pathname === '/' && query !== '' });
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
      if (await openLabel(wanted) || mine !== attempt.current) return;
      const { address, shows } = await destinationOf(wanted, scanned ? { scanned } : { best: bestMatch });
      if (mine !== attempt.current) return;
      setText(shows === 'thing' ? '' : wanted);
      if (shows === 'best' || shows === 'choice') claimFocus();
      navigate(address);
    } catch (failure) {
      if (mine === attempt.current) setError(messageOf(failure));
    }
  };

  const [report] = useDelivery((code) => open(code, true));
  const isListening = isBrowsing(url);
  useLayoutEffect(() => (isListening ? listenForScans(report) : undefined), [isListening, report]);

  return (
    <form
      class="bar-search relative flex max-w-[46rem] flex-1 items-center [&>.icon]:pointer-events-none [&>.icon]:absolute [&>.icon]:left-3 [&>.icon]:w-5 [&>.icon]:text-quiet"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        void open(field.current?.value ?? text);
      }}
    >
      <Icon name="find" />
      <input
        ref={field}
        class="peer border-2 border-ink pl-10"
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
      <kbd class="pointer-events-none absolute right-3 rounded-sm border-[1.5px] border-line px-2 text-quiet [font:inherit] text-sm! peer-focus:hidden peer-not-placeholder-shown:hidden" aria-hidden="true">/</kbd>
      {error && <p class="absolute top-full z-3 my-1 rounded-md bg-bad px-3 py-2 text-ground" role="alert">{error}</p>}
    </form>
  );
}
