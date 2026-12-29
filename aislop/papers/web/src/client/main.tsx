import { checkPicture } from './api.js';
import { mount } from './app.js';

document.addEventListener('error', ({ target }) => {
  if (target instanceof HTMLImageElement) void checkPicture(target.src);
}, true);
mount();
