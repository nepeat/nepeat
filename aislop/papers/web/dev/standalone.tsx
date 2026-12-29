import { createMock } from './mock/index.js';
import { transport } from '../src/client/api.js';
import { mount } from '../src/client/app.js';

Object.assign(transport, createMock(), { leave: () => location.reload() });
document.addEventListener('click', e => {
  const link = e.target instanceof Element && e.target.closest<HTMLAnchorElement>('a[download]');
  if (!link || !link.getAttribute('href')?.startsWith('/api/')) return;
  e.preventDefault();
  void save(link.getAttribute('href')!);
});

async function save(path: string) {
  const response = await transport.request(path);
  if (!response.ok) return;
  const download = document.createElement('a');
  const name = response.headers.get('content-disposition')?.split("filename*=UTF-8''")[1];
  download.download = name ? decodeURIComponent(name) : 'original';
  download.href = URL.createObjectURL(await response.blob());
  download.click();
  setTimeout(() => URL.revokeObjectURL(download.href), 30000);
}
mount();
