import '@fontsource/barlow-semi-condensed/latin-600.css';
import '@fontsource/barlow-semi-condensed/latin-700.css';
import '@fontsource/libre-franklin/latin-400.css';
import '@fontsource/libre-franklin/latin-600.css';
import './wiki.css';
import { watchRail } from '../../../../../aislop/frontend/src/installed';

const root = document.documentElement;
const viewport = window.visualViewport;
if (viewport) {
    const resize = () => root.style.setProperty('--visible-height', `${viewport.height}px`);
    viewport.addEventListener('resize', resize);
    resize();
}
watchRail(edge => {
    if (edge) root.dataset.insetTabs = edge;
    else delete root.dataset.insetTabs;
});

const tree = document.querySelector<HTMLElement>('.explorer');
if (tree) {
    const active = tree.querySelector(`a.wikilink1[data-wiki-id="${CSS.escape(tree.dataset.page!)}"]`);
    if (active) {
        active.setAttribute('aria-current', 'page');
        tree.scrollTop = active.getBoundingClientRect().top - tree.getBoundingClientRect().top - tree.clientHeight / 2;
    }
}

document.querySelector('#find')?.addEventListener('toggle', event => {
    if ((event as ToggleEvent).newState === 'open') document.querySelector<HTMLInputElement>('#find input[type=search]')?.focus();
});
