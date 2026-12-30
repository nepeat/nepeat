import { useEffect, useRef } from 'preact/hooks';

export function Subtabs({ tabs, current }: { tabs: [key: string, name: string, href: string][]; current: string }) {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => nav.current!.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), [current]);
  return <nav class="subtabs" ref={nav}>
    {tabs.map(([key, name, href]) => <a key={key} href={href} aria-current={key === current ? 'page' : undefined}>{name}</a>)}
  </nav>;
}
