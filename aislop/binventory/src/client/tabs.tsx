import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { placeAt } from '../shared/addresses.js';
import { adminAddress, multipleHomes } from './account-storage.js';
import { BackButton, UpdateButton } from './app-controls.js';
import { Snack } from './cat.js';
import { HouseholdList } from './pages/household.js';
import { Icon, type IconName } from './icons.js';
import { useLayout, useLongBar, useStandalone } from './wide/use-wide.js';

type Entry = readonly [address: string, icon: IconName, label: string];

const NEW = '/new';
const COUNT: Entry = ['/count', 'count', 'Count'];
const TABS: readonly Entry[] = [
  ['/', 'find', 'Find'],
  ['/places', 'places', 'Places'],
  ['/scan', 'scan', 'Scan'],
  [NEW, 'add', 'Add'],
  ['/move', 'move', 'Move'],
];
const RAIL_TABS = [...TABS, COUNT];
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

function useInsetRail(installed: boolean) {
  const [active, setActive] = useState(false);
  useLayoutEffect(() => {
    if (!installed) return;
    const root = document.documentElement;
    const probe = document.createElement('div');
    probe.className = 'rail-probe';
    document.body.append(probe);
    let timer: number;
    const read = (settled: boolean) => {
      const { width: left, height: right } = probe.getBoundingClientRect();
      const width = Math.max(left, right);
      if (width >= 78 && width <= 90 && Math.min(left, right) === 0) {
        root.dataset['insetTabs'] = left ? 'left' : 'right';
        root.style.setProperty('--rail', `${width}px`);
        setActive(true);
      } else if (settled) {
        delete root.dataset['insetTabs'];
        root.style.removeProperty('--rail');
        setActive(false);
      }
    };
    const update = () => {
      read(false);
      clearTimeout(timer);
      timer = window.setTimeout(() => read(true), 180);
    };
    const observer = new ResizeObserver(update);
    observer.observe(probe);
    window.addEventListener('resize', update);
    window.addEventListener('pageshow', update);
    screen.orientation?.addEventListener('change', update);
    update();
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      probe.remove();
      window.removeEventListener('resize', update);
      window.removeEventListener('pageshow', update);
      screen.orientation?.removeEventListener('change', update);
      delete root.dataset['insetTabs'];
      root.style.removeProperty('--rail');
    };
  }, [installed]);
  return active;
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
  const inset = useInsetRail(installed);
  const layout = useLayout();
  const isLong = useLongBar() && (!inset || layout === 'pair');
  const tabs = isLong ? RAIL_TABS : TABS;
  const more = isLong ? [STOW, ...OTHERS] : [STOW, COUNT, ...OTHERS];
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
      <BackButton />
      {tabs.map((entry) => {
        const [address, icon, label] = entry;
        return (
          <a key={address} href={address === NEW ? newAddress(url) : address} aria-current={mark(entry)}>
            {address === '/' ? <Snack><Icon name={icon} /></Snack> : <Icon name={icon} />}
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
