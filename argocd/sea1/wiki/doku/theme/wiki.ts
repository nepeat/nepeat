import '@fontsource/barlow-semi-condensed/latin-600.css';
import '@fontsource/barlow-semi-condensed/latin-700.css';
import '@fontsource/libre-franklin/latin-400.css';
import '@fontsource/libre-franklin/latin-600.css';
import './wiki.css';
import { watchRail } from '../../../../../aislop/frontend/src/installed';

declare const jQuery: (ready: () => void) => void;

const root = document.documentElement;
jQuery(() => {
    for (const edit of document.querySelectorAll('.section_highlight_wrapper > .secedit')) {
        const heading = edit.parentElement?.firstElementChild;
        if (!heading?.matches('h1,h2,h3,h4,h5,h6')) continue;
        const row = document.createElement('div');
        row.className = 'section-title';
        heading.before(row);
        row.append(heading, edit);
    }

    const toc = document.querySelector<HTMLElement & { setState?: (state: number) => void }>('#dw__toc h3');
    if (!toc?.setState) return;
    let narrow: boolean | undefined;
    const layout = new ResizeObserver(([entry]) => {
        const compact = entry.contentRect.width < 640;
        if (compact !== narrow) {
            toc.setState?.(compact ? -1 : 1);
            toc.classList.add('ready');
        }
        narrow = compact;
    });
    layout.observe(document.querySelector('#dokuwiki__content')!);
    toc.addEventListener('click', () => layout.disconnect(), { once: true });
});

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
