export const standalone = () =>
  matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export function keepPageSize() {
  const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!;
  const normal = viewport.content;
  const update = () => {
    const installed = standalone();
    document.documentElement.classList.toggle('installed', installed);
    viewport.content = installed ? `${normal}, maximum-scale=1, user-scalable=no` : normal;
  };
  update();
  matchMedia('(display-mode: standalone)').addEventListener('change', update);
}
