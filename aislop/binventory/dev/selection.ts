export const pages = /^src\/(client|shared|splash)\//;

export const areas = {
  suggestions: { tours: ['suggestions'], files: /\/suggestions\b/ },
  cat: { tours: ['cat'], files: /\/cat\b/ },
  browse: { tours: ['home', 'places', 'search'], files: /\/(home|places|finder|place-tree|search|filter-field)\b/ },
  bins: { tours: ['bin', 'drawer', 'toolbox', 'case', 'ammo', 'shelf', 'rack'], files: /\/(drawers|toolbox|case|ammo|thing\.tsx$|rack|slots|compartments|layouts|split-dialog|bin-colors|tree|units)\b/ },
  things: { tours: ['thing', 'add', 'history'], files: /\/(thing|item-actions|edit|name-field|history|pace|attributes|photo|drag|move|pick|manuals|loans|count|tally)\b/ },
  food: { tours: ['stow', 'dates'], files: /\/(dates|lot|lots|stow|take-or-stow|used-up|date-hint)\b/ },
  catalog: { tours: ['types'], files: /\/(type|types|product|products|lookup|scan3d|similar-types)\b/ },
  orders: { tours: ['orders', 'invoices'], files: /\/(invoice|invoices|order|orders|flow|receive|receiving|receipt|return-checks)\b/ },
  labels: { tours: ['labels', 'printer'], files: /\/(label|labels|printing|printer|pairing|tspl|zpl|zebra|picture|letters)\b/ },
  printing: { tours: ['printing'], files: /\/(labels|printing|more-labels|picture)\b/ },
  scanning: { tours: ['scan'], files: /\/(scan|scanner|scanning|decoder|label-photos|label-rules|label-values)\b/ },
  household: { tours: ['household'], files: /\/household\b/ },
  admin: { tours: ['admin'], files: /\/(account|assistants|service|scripts|ux-preview|admin)\b/ },
  welcome: { tours: ['splash'], files: /\/splash\// },
};
