import { useEffect, useState } from 'preact/hooks';

const THEMES = ['light', 'dark'] as const;

export function Theme() {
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
