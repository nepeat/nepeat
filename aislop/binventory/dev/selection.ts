import { devices, type Size } from './contact.js';

export const areas = {
  cat: { tours: ['cat'], files: /\/cat\b/ },
  browse: { tours: ['home', 'places', 'search'], files: /\/(home|places|finder|place-tree|search|filter-field)\b/ },
  bins: { tours: ['bin', 'drawer', 'toolbox', 'case', 'ammo', 'shelf'], files: /\/(drawers|toolbox|case|ammo|rack|slots|compartments|layouts|split-dialog|bin-colors|tree|units)\b/ },
  things: { tours: ['thing', 'add', 'history'], files: /\/(thing|item-actions|edit|name-field|history|pace|attributes|photo|drag|move|pick|manuals|loans|count|tally)\b/ },
  food: { tours: ['stow', 'dates'], files: /\/(dates|lot|lots|stow|take-or-stow|used-up|date-hint)\b/ },
  catalog: { tours: ['types'], files: /\/(type|types|product|products|lookup|scan3d|similar-types)\b/ },
  orders: { tours: ['orders'], files: /\/(order|orders|flow|receive|receiving|receipt|return-checks)\b/ },
  labels: { tours: ['labels', 'printer'], files: /\/(label|labels|printing|printer|pairing|tspl|zpl|zebra|picture|letters)\b/ },
  printing: { tours: ['printing'], files: /\/(labels|printing|more-labels|picture)\b/ },
  scanning: { tours: ['scan'], files: /\/(scan|scanner|scanning|decoder|label-photos|label-rules|label-values)\b/ },
  admin: { tours: ['admin'], files: /\/(account|household|assistants|service|scripts|ux-preview|admin)\b/ },
  welcome: { tours: ['splash'], files: /\/splash\// },
};

export function affected(files: string[]) {
  const names = new Set<string>();
  for (const file of files) {
    if (!/^src\/(client|shared|splash)\//.test(file)) continue;
    const matches = Object.entries(areas).filter(([, area]) => area.files.test(file));
    if (!matches.length) return ['all'];
    for (const [name] of matches) names.add(name);
    if (/\/thing\.tsx$/.test(file)) names.add('bins');
  }
  return [...names];
}

export function select<T extends { name: string }>(catalog: Record<string, T[]>, names: string[], groups: Record<string, { tours: string[] }> = areas) {
  const chosen = new Map<string, T>();
  for (const name of names) {
    const area = Object.hasOwn(groups, name) ? groups[name] : undefined;
    const keys = name === 'all' ? Object.keys(catalog) : area?.tours ?? [name.replace(/^tour:/, '')];
    for (const key of keys) {
      const [tour, step, extra] = key.split('.');
      const matching = Object.hasOwn(catalog, tour!) ? catalog[tour!]!.filter((one) => step === undefined || step === one.name) : [];
      if (extra !== undefined || !matching.length) throw new Error(`Unknown area, tour or step: ${key}. See --help.`);
      for (const shot of matching) {
        const id = `${tour}.${shot.name}`;
        chosen.set(id, { ...shot, name: id });
      }
    }
  }
  return [...chosen.values()];
}

export const split = (text: string) => text.split(/[,\s]+/).filter(Boolean);

export function sizes(text?: string) {
  if (text === undefined) return;
  const wanted = [...new Set(split(text))] as Size[];
  if (!wanted.length || wanted.some((size) => !devices.includes(size))) throw new Error(`Choose devices from ${devices.join(', ')}`);
  return wanted;
}

export function directive(body: string) {
  const line = /^Tours:[ \t]*(.*)$/im.exec(body)?.[1];
  if (line === undefined) return;
  const [names, ...fields] = line.split(';').map((part) => part.trim());
  const result: { names: string[]; devices?: string; crop?: string; demo?: boolean } = { names: split(names!) };
  for (const field of fields) {
    const option = /^(devices|crop):\s*(.+)$/i.exec(field);
    if (field === 'demo') result.demo = true;
    else if (option) result[option[1]!.toLowerCase() as 'devices' | 'crop'] = option[2]!;
    else throw new Error(`Unknown Tours option: ${field}`);
  }
  return result;
}
