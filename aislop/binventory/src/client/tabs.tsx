import { watchRail } from '@aislop/frontend/installed';
import { moveInMenu } from '@aislop/frontend/menu';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { placeAt } from '../shared/addresses.js';
import { adminAddress, multipleHomes } from './account-storage.js';
import { BackButton, UpdateButton } from './app-controls.js';
import { Snack } from './cat.js';
import { HouseholdList } from './pages/household.js';
import { Icon, type IconName } from './icons.js';
import { useLayout, useLongBar, useStandalone } from './wide/use-wide.js';
import { isForWriters, useMayWrite } from './rights.js';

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
const MEMBER_TABS = TABS.map((entry) => entry[0] === NEW ? COUNT : entry);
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
    const stop = watchRail((edge) => {
      if (edge) root.dataset.insetTabs = edge;
      else delete root.dataset.insetTabs;
      setActive(!!edge);
    });
    return () => {
      stop();
      delete root.dataset.insetTabs;
    };
  }, [installed]);
  return active;
}

/**
 * The pages of the phone: at the bottom of an upright screen, and at the side where there is little height or
 * much width. Every page without a tab of its own is in a menu at the end.
 */
export function Tabs({ url, update, setMore }: { url: URL; update: boolean; setMore?: ((slot: HTMLLIElement | null) => void) | undefined }) {
  const installed = useStandalone();
  const [isMenuOpen, setMenuOpen] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const inset = useInsetRail(installed);
  const layout = useLayout();
  const isLong = useLongBar() && (!inset || layout === 'pair');
  const writes = useMayWrite();
  const tabs = !writes ? MEMBER_TABS : isLong ? RAIL_TABS : TABS;
  const more = !writes ? [STOW, ...OTHERS.filter(([address]) => !isForWriters(address))] : isLong ? [STOW, ...OTHERS] : [STOW, COUNT, ...OTHERS];
  const mark = (entry: Entry) => (isOpen(entry, url) ? 'page' : undefined);

  const close = () => {
    setMenuOpen(false);
    button.current?.focus();
  };

  useEffect(() => setMenuOpen(false), [url.href]);
  useLayoutEffect(() => {
    if (!isMenuOpen) return;
    const press = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return moveInMenu(event, menu.current!);
      event.preventDefault();
      close();
    };
    document.addEventListener('keydown', press);
    return () => document.removeEventListener('keydown', press);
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
          {update ? <span class="update-mark rounded-sm bg-label px-1 text-sm leading-[1.4rem] font-bold whitespace-nowrap text-on-label" role="status">Update</span> : <Icon name="more" />}
          More
        </button>
        {isMenuOpen && (
          <>
            <div class="fixed inset-0 -z-1" onClick={close} />
            <ul id="more-pages" class="more-pages" ref={menu} onClick={() => setMenuOpen(false)}>
              {setMore && <li ref={setMore} class="bin-actions" onClickCapture={() => button.current?.focus()} />}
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
