import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { RequestReload } from '../reload.js';
import { Bins } from './bins.js';
import { nothing } from './block.js';
import { Buttons, Fields } from './controls.js';
import { Dialogs } from './dialogs.js';
import { Labels } from './labels.js';
import { Cards, Lists } from './lists.js';
import { Messages, Navigation } from './messages.js';
import { letScroll, quieten } from './quiet.js';
import { Scanning } from './scanning.js';
import { Shelves } from './shelves.js';
import { Dates, Status } from './status.js';
import './ux-preview.css';

quieten();

/** Made once, so that a section stays as it is while the ones after it are added. */
const SECTIONS = Object.entries({ Shelves, Labels, Bins, Buttons, Fields, Status, Dates, Lists, Cards, Messages, Dialogs, Scanning, Navigation }).map(([name, Content]) => {
  const id = name.toLowerCase();
  return {
    link: <a key={id} href={`#${id}`} target="_self">{name}</a>,
    section: <section key={id} id={id} class="ux-section"><h2>{name}</h2><div class="ux-blocks"><Content /></div></section>,
  };
});
const PAUSE = 30;
const THEMES = ['light', 'dark'] as const;
const reload = () => location.reload();

function Theme() {
  const [theme, setTheme] = useState<(typeof THEMES)[number]>(() => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
  }, [theme]);
  return (
    <div class="ux-theme" role="group" aria-label="Theme">
      {THEMES.map((each) => (
        <button key={each} type="button" aria-pressed={each === theme} onClick={() => setTheme(each)}>{each === 'light' ? 'Light' : 'Dark'}</button>
      ))}
    </div>
  );
}

/** Every element of the app in its variants, with invented data. */
export function UxPreview({ children }: { children: ComponentChildren }) {
  /** One after the other, so that the first can be seen while the others are drawn. */
  const [drawn, setDrawn] = useState(1);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (drawn < SECTIONS.length) return setDrawn(drawn + 1);
      letScroll();
      if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
    }, PAUSE);
    return () => clearTimeout(timer);
  }, [drawn]);
  return (
    <main class="ux-preview" aria-busy={drawn < SECTIONS.length}>
      <RequestReload.Provider value={reload}>{children}</RequestReload.Provider>
      <div class="ux-jump">
        <nav aria-label="Sections">{SECTIONS.map(({ link }) => link)}</nav>
        <Theme />
      </div>
      <RequestReload.Provider value={nothing}>
        {SECTIONS.slice(0, drawn).map(({ section }) => section)}
      </RequestReload.Provider>
    </main>
  );
}
