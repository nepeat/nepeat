export const pages = /^src\/(client|shared|splash)\//;

export const areas = {
  tags: { tours: ['tags'], files: /\/(household-)?tags\b/ },
  suggestions: { tours: ['suggestions'], files: /\/suggestions\b/ },
  cat: { tours: ['cat'], files: /\/cat\b/ },
  browse: { tours: ['home', 'places', 'search'], files: /\/(home|places|finder|place-tree|search|filter-field)\b/ },
  bins: { tours: ['bin', 'drawer', 'toolbox', 'case', 'ammo', 'shelf', 'rack'], files: /\/(drawers|toolbox|case|ammo|thing\.tsx$|rack|slots|compartments|layouts|split-dialog|bin-colors|tree|units)\b/ },
  things: { tours: ['thing', 'add', 'history'], files: /\/(thing|item-actions|edit|name-field|history|pace|attributes|photo|drag|move|pick|manuals|loans|count|count-stock|tally)\b/ },
  food: { tours: ['stow', 'dates'], files: /\/(dates|lot|lots|stow|take-or-stow|used-up|date-hint)\b/ },
  catalog: { tours: ['types'], files: /\/(type|types|product|products|lookup|scan3d|similar-types)\b/ },
  orders: { tours: ['orders', 'invoices'], files: /\/(invoice|invoices|order|orders|flow|receive|receiving|receipt|return-checks)\b/ },
  labels: { tours: ['labels', 'printer'], files: /\/(label|labels|printing|printer|pairing|tspl|zpl|zebra|picture|letters)\b/ },
  printing: { tours: ['printing'], files: /\/(labels|printing|more-labels|picture)\b/ },
  scanning: { tours: ['scan'], files: /\/(scan|scanner|scanning|decoder|label-photos|label-rules|label-values)\b/ },
  household: { tours: ['household'], files: /\/household\b/ },
  members: { tours: ['member'], files: /\/rights\b/ },
  lending: { tours: ['lending'], files: /\/loans\b/ },
  admin: { tours: ['admin', 'logins'], files: /\/(account|assistants|service|scripts|ux-preview|admin)\b/ },
  welcome: { tours: ['splash'], files: /\/splash\// },
};

const browsers: Record<keyof typeof areas, string[]> = {
  tags: ['tags'],
  suggestions: ['suggestions'],
  cat: ['cat'],
  browse: ['search-results', 'navigation', 'list-pages', 'shelves', 'wide'],
  bins: ['bin-colors', 'cases', 'drawers', 'nested-shelves', 'rack-camera', 'rack-photo', 'rack-spots', 'shelves', 'slots'],
  things: [
    'add-draft', 'attributes', 'count-camera', 'drag-mouse', 'drag-touch', 'history-filter', 'item-actions', 'lend-picks', 'loan-list',
    'loans', 'manuals', 'move-feedback', 'names', 'open-forms', 'pace', 'pending-picks', 'pick-list', 'pictures', 'take-or-stow',
  ],
  food: ['dates', 'last-stow', 'lot-forms', 'search-results', 'stock-controls', 'take-or-stow', 'used-up'],
  catalog: ['add-draft', 'lookup', 'names', 'scans3d', 'types'],
  orders: ['flow', 'invoices', 'orders', 'package-photo', 'return-checks'],
  labels: ['label', 'label-letters', 'print', 'print-lists', 'printer-setup', 'zebra', 'zebra-setup'],
  printing: ['print', 'print-lists', 'printer-setup', 'zebra', 'zebra-setup'],
  scanning: ['scan', 'scanner', 'package-photo'],
  household: ['households', 'invites'],
  members: ['roles'],
  lending: ['lend-picks', 'loan-list', 'loans', 'roles'],
  admin: ['assistants', 'households', 'operator', 'scripts', 'ux-preview'],
  welcome: ['splash', 'player'],
};

export const isBrowser = (file: string) => file.endsWith('-browser.test.ts');

export function browserTests(changed: string[]) {
  const tests = new Set(changed.filter(isBrowser));
  for (const file of changed) {
    if (!pages.test(file) && !file.startsWith('src/server/')) continue;
    if (file === 'src/client/bin-sketches.tsx') {
      for (const name of ['drawers', 'slots', 'search-results']) tests.add(`test/${name}-browser.test.ts`);
      continue;
    }
    const matches = (Object.keys(areas) as (keyof typeof areas)[]).filter((name) => areas[name].files.test(file));
    if (!matches.length) return;
    for (const name of matches) for (const test of browsers[name]) tests.add(`test/${test}-browser.test.ts`);
  }
  return [...tests];
}

export function prChecks(changed: string[]) {
  if (!changed.length || changed.length > 64 || !changed.every((file) =>
    file === 'dev/ship.ts' || /^(src\/(client|splash|server)\/[\w./-]+\.(tsx?|css)|test\/[\w./-]+\.test\.tsx?)$/.test(file),
  )) return;
  const browser = browserTests(changed);
  if (!browser) return;
  const server = new Set(['test/addresses.test.ts', 'test/page-addresses.test.ts', ...changed.filter((file) => !isBrowser(file))]);
  const count = Math.max(4, Math.min(14, browser.length));
  return {
    server: [...server].join(' '),
    browser: browser.join(' ') || 'none',
    slices: Array.from({ length: count }, (_, index) => `${index + 1}/${count}`),
    lint: changed.filter((file) => !file.endsWith('.css')).join(' '),
  };
}
