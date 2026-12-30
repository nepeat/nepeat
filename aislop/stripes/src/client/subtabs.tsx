import { useEffect, useRef } from 'preact/hooks';

export function Subtabs({ tabs, current }: { tabs: [key: string, name: string, href: string][]; current: string }) {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => nav.current!.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), [current]);
  return <nav class="-m-2 flex gap-2 overflow-x-auto p-2 print:hidden" ref={nav}>
    {tabs.map(([key, name, href]) => <a key={key} href={href} aria-current={key === current ? 'page' : undefined}
      class="grid min-h-touch min-w-touch flex-none place-content-center rounded-full bg-fill px-4 font-condensed font-semibold no-underline aria-[current]:bg-ink aria-[current]:text-ground">{name}</a>)}
  </nav>;
}
