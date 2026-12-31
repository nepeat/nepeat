import { useLayoutEffect, useState } from 'preact/hooks';

/** `#settings/profiles` gives ['settings', 'profiles']. */
const route = () => location.hash.replace(/^#\/?/, '').split('/');

export function useRoute(): string[] {
  const [parts, show] = useState(route);
  useLayoutEffect(() => {
    const changed = () => show(route());
    addEventListener('hashchange', changed);
    return () => removeEventListener('hashchange', changed);
  }, []);
  return parts;
}
