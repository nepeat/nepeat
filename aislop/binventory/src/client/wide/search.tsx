import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { isBrowsing, searchAddress } from '../../shared/addresses.js';
import { api } from '../api.js';
import { useAction } from '../hooks.js';
import { Icon } from '../icons.js';
import { navigate } from '../router.js';
import { useDelivery } from '../scanning/delivery.js';
import { listenForScans } from '../scanning/keys.js';
import { claimFocus } from './keys.js';

const SEARCH_AFTER = 120;

export function SearchField({ url, field }: { url: URL; field: RefObject<HTMLInputElement | null> }) {
  const query = url.searchParams.get('q') ?? '';
  const [text, setText] = useState(query);
  const { error, run } = useAction();
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const shown = useRef('');

  useEffect(() => {
    const isOwn = shown.current === url.href;
    shown.current = '';
    if (isOwn) return;
    clearTimeout(waiting.current);
    setText(query);
  }, [url.href]);

  const show = (wanted: string) => {
    if (!wanted.trim() && !query) return;
    shown.current = new URL(searchAddress(wanted), url).href;
    navigate(searchAddress(wanted), { replace: url.pathname === '/' && query !== '' });
  };
  const type = (typed: string) => {
    setText(typed);
    clearTimeout(waiting.current);
    waiting.current = setTimeout(() => show(typed), SEARCH_AFTER);
  };
  const open = (typed: string, scanned = false) =>
    run(async () => {
      clearTimeout(waiting.current);
      const wanted = typed.trim();
      if (!wanted) return;
      const exact = await api.scan(wanted);
      if (exact.length === 1) {
        setText('');
        return navigate(`/${exact[0]!.code}`);
      }
      const [best] = exact.length > 1 ? [] : await api.search(wanted, scanned);
      setText(wanted);
      claimFocus();
      navigate(best ? `/${best.code}?q=${encodeURIComponent(wanted)}` : searchAddress(wanted));
    });

  const report = useDelivery((code) => open(code, true));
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
          clearTimeout(waiting.current);
          setText(query);
          event.currentTarget.blur();
        }}
      />
      <kbd aria-hidden="true">/</kbd>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
