import { devices, type Size } from './contact.js';

export type Areas = Record<string, { tours: string[]; files: RegExp }>;

export function affected(files: string[], pages: RegExp, areas: Areas) {
  const names = new Set<string>();
  for (const file of files) {
    if (file.startsWith('aislop/')) return ['all'];
    if (!pages.test(file)) continue;
    const matches = Object.entries(areas).filter(([, area]) => area.files.test(file));
    if (!matches.length) return ['all'];
    for (const [name] of matches) names.add(name);
  }
  return [...names];
}

export function select<T extends { name: string }>(catalog: Record<string, T[]>, names: string[], groups: Areas) {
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
