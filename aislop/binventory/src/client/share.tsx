import { useEffect, useState } from 'preact/hooks';
import { Icon } from './icons.js';

export function Share({ title, path }: { title: string; path: string }) {
  const [message, say] = useState('');
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => say(''), 2500);
    return () => clearTimeout(timer);
  }, [message]);

  const share = async () => {
    say('');
    const url = new URL(path, document.documentElement.dataset['origin'] ?? location.origin).href;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, url });
      } catch (error) {
        if (!(error instanceof Error && error.name === 'AbortError')) say('Could not share');
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      say('Link copied');
    } catch {
      say('Could not copy');
    }
  };
  return (
    <span class="share flex flex-none print:hidden">
      <button type="button" class="min-h-touch min-w-touch p-0" aria-label="Share" title="Share" onClick={share}><Icon name="share" /></button>
      <span role="status" class={message && 'pointer-events-none absolute top-[calc(100%+0.25rem)] right-0 z-2 w-max rounded-md bg-ink px-3 py-2 text-ground'}>{message}</span>
    </span>
  );
}
