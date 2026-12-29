import { standalone, watchCover } from '@aislop/frontend/installed';

if (standalone()) {
  document.documentElement.classList.add('standalone');
  const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!;
  viewport.content += ', maximum-scale=1, user-scalable=no';
  watchCover('dialog[open]');
}
