import { isShelf, isTier, type BinColor, type Thing } from '../shared/types.js';
import { describeType } from './format.js';
import './bin-colors.css';

const PATHS = {
  picks: 'M10 6h10M10 12h10M10 18h10M3 5l2 2 3-4M3 11l2 2 3-4M3 17h3v3H3z',
  back: 'M20 12H4m7-7-7 7 7 7',
  update: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
  find: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM15.5 15.5 21 21',
  home: 'M4 11l8-7 8 7M6 9.500V20h12V9.500M10 20v-6h4v6',
  labels: 'M4 5h16v14H4zM7 8h4v4H7zM14 9h3M14 12h3M7 16h10',
  scripts: 'M8 6l-5 6 5 6M16 6l5 6-5 6M13.5 4l-3 16',
  types: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  attributes: 'M3 6h5m4 0h9M3 12h10m4 0h4M3 18h3m4 0h11M8 4h4v4H8zM13 10h4v4h-4zM6 16h4v4H6z',
  account: 'M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM4.500 20.500c.800-4 3.800-5.500 7.500-5.500s6.700 1.500 7.500 5.500',
  admin: 'M12 3l7.500 2.500V11c0 5-3 8-7.500 10-4.500-2-7.500-5-7.500-10V5.500z',
  history: 'M4 12a8 8 0 1 1 2.500 5.800M4 12l-1.500-2.500M4 12l2.500-1.500M12 8v4.500l3 1.500',
  dates: 'M4 5h16v16H4zM8 3v4M16 3v4M4 10h16M12 13v2M12 18h.01',
  soon: 'M12 4v8l5 3',
  places: 'M9 4 3 6.5v13.5l6-2.5 6 2.5 6-2.5V4l-6 2.5zM9 4v13.5M15 6.5V20',
  scan: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M7.5 8.5v7M10.5 8.5v7M13.5 8.5v7M16.5 8.5v7',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3zM8 13a4 4 0 1 0 8 0 4 4 0 0 0-8 0',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 14v6h16v-6',
  share: 'M12 14V2m-4 4 4-4 4 4M8 9H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-2',
  move: 'M3 12h13M11 6l6 6-6 6M21 4v16',
  lend: 'M4 8h16l-4-4M20 16H4l4 4',
  count: 'M9 6h12M9 12h12M9 18h12M3 6l1.5 1.5L7 4.5M3 12l1.5 1.5L7 10.5M3 18l1.5 1.5L7 16.5',
  location: 'M12 21s7-6.3 7-11.5A7 7 0 0 0 5 9.500C5 14.700 12 21 12 21zM12 7.500a2 2 0 1 1 0 4 2 2 0 0 1 0-4z',
  bin: 'M3 5h18v4H3zM4.500 9l1.200 11h12.600L19.500 9M9.500 13h5',
  ammo: 'M7 8V5q0-2 2-2h5q2 0 2 2v3M2 8h18v3H2zM3 11l1 10h15l1-10M19 8h3v7h-3z',
  toolbox: 'M8 6V3h8v3M3 6h18v5H3zM4.500 11v10h15V11M4.500 14.500h15M4.500 18h15',
  case: 'M3 5h18v14H3zM9 5v14M15 5v14M3 12h18',
  shelf: 'M4.500 3v18M19.500 3v18M4.500 6h15M4.500 12h15M4.500 18h15',
  level: 'M3 13v8M21 13v8M3 17h18M6 17V8h6.500v9M15 17v-5h3.500v5',
  asset: 'M4 5h16v11H4zM9 20h6M12 16v4',
  oneOff: 'M5 3h9l5 5v13H5zM14 3v5h5M8 12h8M8 16h5',
  consumable: 'M12 3c4.400 0 8 1.300 8 3s-3.600 3-8 3-8-1.300-8-3 3.600-3 8-3zM4 6v12c0 1.700 3.600 3 8 3s8-1.300 8-3V6',
  food: 'M4 3v6a3 3 0 0 0 6 0V3M7 3v18M19 3c-3 1-5 5-5 11h5M19 3v18',
  portable: 'M8 8V6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 8h18v11H3z',
  stationary: 'M12 3v10M8 3h8M6 13h12M12 13v8',
  light: 'M8 3h8v4l-2 3v11h-4V10L8 7zM8 7h8',
  chevron: 'M9 5l7 7-7 7',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'M5 12.500l4.500 4.500L19 7.500',
  ready: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M7.5 12l3 3 6-6',
  attention: 'M10.3 4a2 2 0 0 1 3.4 0l8.2 14a2 2 0 0 1-1.7 3H3.8a2 2 0 0 1-1.7-3zM12 9v4.5M12 17h.01',
  offline: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M5 5l14 14',
  key: 'M9.7 10.3a6 6 0 1 1 4 4L11 17H8v3H3v-3l6.7-6.7M16 8h.01',
  stow: 'M12 3v11M7 9.500l5 5 5-5M4 15v5h16v-5',
  add: 'M12 5v14M5 12h14',
  more: 'M5 11a1 1 0 1 1 0 2 1 1 0 0 1 0-2zM12 11a1 1 0 1 1 0 2 1 1 0 0 1 0-2zM19 11a1 1 0 1 1 0 2 1 1 0 0 1 0-2z',
  printer: 'M7 8V3h10v5M7 17H4V8h16v9h-3M7 14h10v7H7z',
  cube: 'M12 3l8 4.500v9L12 21l-8-4.500v-9zM4 7.500l8 4.500 8-4.500M12 12v9',
  orders: 'M5 3h14v18l-2.500-1.500L14 21l-2-1.500L10 21l-2.500-1.500L5 21zM8.500 8h7M8.500 12h7',
} as const;

export type IconName = keyof typeof PATHS;
export const ICONS = Object.keys(PATHS) as IconName[];

type ForIcon = Pick<Thing, 'type' | 'tier' | 'portable' | 'oneOffKind' | 'slot' | 'binColor' | 'binLook' | 'food' | 'toolbox' | 'grid'>;

export function ThingIcon({ thing, decorative }: { thing: ForIcon; decorative?: boolean }) {
  const name = thing.food ? 'food' : thing.oneOffKind ? 'oneOff' : isShelf(thing) ? 'shelf' : isTier(thing) ? 'level' : thing.toolbox ? 'toolbox' : thing.grid ? 'case' : thing.binLook ?? thing.type;
  return <Icon name={name} binColor={thing.binColor} label={decorative ? undefined : describeType(thing)} />;
}

export const Icon = ({ name, label, binColor }: { name: IconName; label?: string | undefined; binColor?: BinColor | undefined }) => (
  <svg class="icon" viewBox="0 0 24 24" data-bin-color={binColor} role={label ? 'img' : undefined} aria-hidden={label ? undefined : 'true'}>
    {label && <title>{label}</title>}
    <path d={PATHS[name]} />
    {binColor === 'clear' && <path d="m7 18 7-7m-2 7 5-5" stroke="#708e9d" stroke-width="1.5" />}
  </svg>
);
