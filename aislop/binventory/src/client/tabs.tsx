import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { placeAt } from '../shared/addresses.js';
import { adminAddress, multipleHomes } from './account-storage.js';
import { BackButton, UpdateButton } from './app-controls.js';
import { useRail } from './duo.js';
import { HouseholdList } from './pages/household.js';
import { Icon, type IconName } from './icons.js';
import { useLongBar, useStandalone } from './wide/use-wide.js';

type Entry = readonly [address: string, icon: IconName, label: string];

const NEW = '/new';
const COUNT: Entry = ['/count', 'count', 'Count'];
const ADD: Entry = [NEW, 'add', 'Add'];
const MOVE: Entry = ['/move', 'move', 'Move'];
const SCAN: Entry = ['/scan', 'scan', 'Scan'];
const FIND: Entry = ['/', 'find', 'Find'];
const PLACES: Entry = ['/places', 'places', 'Places'];
const TABS: readonly Entry[] = [
  FIND, PLACES, SCAN, ADD, MOVE,
];
const STOW: Entry = ['/stow', 'stow', 'Stow'];
const OTHERS: readonly Entry[] = [
  ['/orders', 'orders', 'Orders'],
  ['/picks', 'picks', 'Pick lists'],
  ['/loans', 'lend', 'Lent out'],
  ['/types', 'types', 'Types'],
  ['/attributes', 'attributes', 'Attributes'],
  ['/list/dates', 'dates', 'Lot dates'],
  ['/labels', 'labels', 'Print labels'],
  ['/printer', 'printer', 'Label printer'],
  ['/scripts', 'scripts', 'Barcode scripts'],
  ['/history', 'history', 'History'],
  ['/account', 'account', 'Account'],
  ...(adminAddress ? [[adminAddress, 'admin', 'Admin'] as const] : []),
];

const isOpen = ([address]: Entry, { pathname }: URL) => pathname === address || (address !== '/' && pathname.startsWith(`${address}/`));

/** The form starts in the place that is open. Where it is open already, it stays as it is. */
function newAddress(url: URL): string {
  if (url.pathname === NEW) return NEW + url.search;
  const place = placeAt(url);
  return place ? `${NEW}?in=${place}` : NEW;
}

/**
 * The pages of the phone: at the bottom of an upright screen, and at the side where there is little height or
 * much width. Every page without a tab of its own is in a menu at the end.
 */
export function Tabs({ url, update }: { url: URL; update: boolean }) {
  const installed = useStandalone();
  const [isMenuOpen, setMenuOpen] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const isLong = useLongBar();
  const rail = useRail();
  const tabs = rail === 'safari' ? [ADD, SCAN, FIND, PLACES]
    : rail ? [ADD, SCAN, FIND, PLACES, MOVE, COUNT] : isLong ? [...TABS, COUNT] : TABS;
  const more = [STOW, ...[MOVE, COUNT].filter((entry) => !tabs.includes(entry)), ...OTHERS];
  const mark = (entry: Entry) => (isOpen(entry, url) ? 'page' : undefined);

  const close = () => {
    setMenuOpen(false);
    button.current?.focus();
  };

  useEffect(() => setMenuOpen(false), [url.href]);
  useLayoutEffect(() => {
    if (!isMenuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [isMenuOpen]);

  return (
    <nav
      class="tabs"
      aria-label="Main"
      ref={nav}
      onFocusOut={(event) => {
        const next = event.relatedTarget as Node | null;
        if (next && !nav.current?.contains(next)) setMenuOpen(false);
      }}
    >
      <BackButton rail={!!rail && rail !== 'safari'} />
      {tabs.map((entry) => {
        const [address, icon, label] = entry;
        return (
          <a key={address} href={address === NEW ? newAddress(url) : address} aria-current={mark(entry)}>
            <Icon name={icon} />
            {label}
          </a>
        );
      })}
      <div class="more">
        <button
          type="button"
          ref={button}
          aria-label={update ? 'More, update available' : undefined}
          aria-expanded={isMenuOpen}
          aria-controls="more-pages"
          aria-current={more.some(mark) ? 'true' : undefined}
          onClick={() => setMenuOpen(!isMenuOpen)}
        >
          {update ? <span class="update-mark" role="status">Update</span> : <Icon name="more" />}
          More
        </button>
        {isMenuOpen && (
          <>
            <div class="more-outside" onClick={close} />
            <ul id="more-pages" class="more-pages" onClick={() => setMenuOpen(false)}>
              {(update || installed) && <li><UpdateButton available={update} /></li>}
              {multipleHomes && <li><HouseholdList /></li>}
              {more.map((entry) => {
                const [address, icon, label] = entry;
                return (
                  <li key={address}>
                    <a href={address} target={address === adminAddress ? '_self' : undefined} aria-current={mark(entry)}>
                      <Icon name={icon} />
                      {label}
                    </a>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </nav>
  );
}
