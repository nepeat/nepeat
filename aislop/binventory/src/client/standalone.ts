if (matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true) {
  document.documentElement.classList.add('standalone');
  document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!.content += ', maximum-scale=1, user-scalable=no';
}
