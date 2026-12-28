if (matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone) {
  document.documentElement.classList.add('installed');
  document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!.content += ', maximum-scale=1, user-scalable=no';
}
