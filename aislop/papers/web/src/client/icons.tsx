import { Glyph, paths } from '@aislop/frontend/icons';
export const PATHS = {
  settings: 'M4 7h8M16 7h4M4 17h4M12 17h8M12 7a2 2 0 1 0 4 0 2 2 0 0 0-4 0M8 17a2 2 0 1 0 4 0 2 2 0 0 0-4 0',
  connections: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4',
  admin: 'M12 3l7.500 2.500V11c0 5-3 8-7.500 10-4.500-2-7.500-5-7.500-10V5.500z',
  leave: 'M14 4H5v16h9M10 12h11M17 8l4 4-4 4',
  menu: 'M3 5h18M3 12h18M3 19h18',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  split: 'M3 4h18v5H3zM3 15h18v5H3zM3 12h2m3 0h2m3 0h2m3 0h2',
  join: 'M5 10V3h14v7M5 14v7h14v-7M3 12h18',
  delete: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  restore: 'M4 11a8 8 0 1 1 2 7M4 5v6h6M12 8v5l3 2',
  again: 'M19 15a8 8 0 1 1 0-6M20 4v6h-6',
  up: 'M12 20V4M5 11l7-7 7 7',
  down: 'M12 4v16M5 13l7 7 7-7',
  swap: 'M8 20V4M3 9l5-5 5 5M16 4v16m-5-5 5 5 5-5',
  back: paths.back,
  find: paths.find,
  camera: paths.camera,
  add: paths.add,
  close: paths.close,
  check: paths.check,
  chevron: paths.chevron,
  bin: paths.bin,
  asset: paths.asset,
  paper: paths.paper,
  calendar: paths.calendar,
  filter: paths.filter,
  list: paths.list,
  edit: 'M4 20l1-4.500L16.500 4l3.500 3.500L8.500 19zM14 6.500l3.500 3.500',
  drop: paths.drop,
  upload: 'M12 14V3M7 7.500l5-5 5 5M4 15v5h16v-5',
  send: 'M4 12h14M12 6l6 6-6 6M21 4v16',
  library: 'M4 4h4v16H4zM8 7h4v13H8zM13.500 7.200l3.800-1.100 3.700 13-3.800 1.100zM2 20h9',
  time: 'M6 2v4M6 10v4M6 18v4M6 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM6 14a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM12 8h9M12 16h9',
  unsure: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM9.400 9.500a2.600 2.600 0 1 1 3.700 2.400c-.800.400-1.100.900-1.100 1.700M12 16.800h.01',
};

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return <Glyph path={PATHS[name]} />;
}

export const FIGURES = {
  book: <g><path d="M150 60C110 30 60 24 10 30v230c50-6 100 0 140 30 40-30 90-36 140-30V30c-50-6-100 0-140 30zM150 60v230M46 84c26-2 48 2 70 12M46 130c26-2 48 2 70 12M46 176c26-2 48 2 70 12M254 84c-26-2-48 2-70 12M254 130c-26-2-48 2-70 12M254 176c-26-2-48 2-70 12"/></g>,
  washer: <g><rect width="300" height="340" rx="16"/><path d="M0 70h300M24 36h90M250 36h24"/><circle cx="214" cy="36" r="14"/><circle cx="150" cy="200" r="96"/><circle cx="150" cy="200" r="70"/><path d="M92 216c30-26 50 18 84-6 14-10 24-10 42 0"/></g>,
  boiler: <g><rect x="40" width="220" height="300" rx="14"/><path d="M40 220h220M80 300v50M130 300v50M180 300v50M230 300v50M150 60c34 36 40 58 40 78a40 40 0 1 1-80 0c0-14 8-26 18-36 2 14 8 20 14 22 2-20 0-40 8-64z"/><circle cx="90" cy="256" r="16"/><circle cx="210" cy="256" r="10"/></g>,
  espresso: <g><path d="M20 40h260v70H20zM40 110h90v210H40zM130 320h150M20 340h270M190 110v34h50v-34M200 144h30v20h-30zM196 230h48l-6 60h-36zM244 240h14c14 0 14 28-10 28M60 70h60"/><circle cx="240" cy="74" r="16"/></g>,
  printer: <g><path d="M20 110h260v190H20zM50 110V60c0-20 14-34 34-34h132c20 0 34 14 34 34v50M70 240h160M90 240v90h120v-90M110 262h46v40h-46M172 268h22M172 286h22"/><circle cx="244" cy="140" r="9"/><circle cx="212" cy="140" r="9"/></g>,
  roll: <g><circle cx="130" cy="150" r="120"/><circle cx="130" cy="150" r="42"/><circle cx="130" cy="150" r="92"/><path d="M130 270h170v-56h-66"/></g>,
  chip: <g><rect x="50" y="30" width="200" height="150" rx="6"/><path d="M50 74h200M70 180v110M110 180v110M150 180v110M190 180v110M230 180v110"/><circle cx="150" cy="52" r="10"/></g>,
  relay: <g><rect y="20" width="300" height="230" rx="8"/><path d="M20 50h52v90H20zM88 50h52v90H88zM156 50h52v90h-52zM224 50h52v90h-52zM20 190h256M36 190v34M76 190v34M116 190v34M156 190v34M196 190v34M236 190v34M270 190v34"/></g>,
};
