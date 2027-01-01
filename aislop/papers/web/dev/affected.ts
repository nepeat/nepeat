const areas: [RegExp, string[]][] = [
  [/^admin$/, ['admin']],
  [/^connections$/, ['connections', 'session']],
  [/^inventory$/, ['inventory', 'review']],
  [/^versions$/, ['versions', 'uploads', 'inventory', 'arrange']],
  [/^description(-editor)?$/, ['description', 'redaction']],
  [/^(viewer|page-text|text-view)$/, ['viewer', 'text', 'redaction']],
  [/^paystub$/, ['paystub', 'redaction']],
  [/^arrange$/, ['arrange', 'removals', 'back']],
  [/^(add|adding|camera|drafts|intake|preview|scan|sheets|upload)$/, ['add', 'long-page', 'uploads', 'photo-recovery', 'notice']],
  [/^(library|timeline)$/, ['library', 'many', 'back', 'keyboard']],
  [/^(bill|decisions|review|reread|asking)$/, ['review', 'reread', 'unsure', 'corrections', 'inventory']],
];

export function affected(files: string[], available: string[]) {
  const selected = new Set<string>();
  for (const file of files) {
    if (available.includes(file)) {
      selected.add(file);
      continue;
    }
    if (/^test\/[\w-]+\.test\.ts$/.test(file) && !file.endsWith('-browser.test.ts')) continue;
    const module = /^src\/client\/([\w-]+)\.(tsx?|css)$/.exec(file)?.[1];
    const names = module && areas.find(([pattern]) => pattern.test(module))?.[1];
    if (!names) return available;
    for (const name of names) {
      const test = `test/${name}-browser.test.ts`;
      if (!available.includes(test)) return available;
      selected.add(test);
    }
  }
  return files.length ? [...selected] : available;
}
