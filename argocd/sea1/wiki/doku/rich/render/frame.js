import { checkDiagram, checkSvg } from './policy.js';

export function render(draw) {
    window.addEventListener('message', async event => {
        if (event.source !== parent || window.origin !== 'null' || !event.ports.length) return;
        const port = event.ports[0];
        const main = document.querySelector('main');
        try {
            await draw(event.data, main);
            const observer = new ResizeObserver(() => port.postMessage(main.offsetHeight));
            observer.observe(main);
        } catch {
            port.postMessage(0);
        }
    }, { once: true });
}

export function diagram(toSvg) {
    render(async (text, main) => {
        checkDiagram(text);
        const svg = await toSvg(text);
        checkSvg(svg);
        const image = document.createElement('img');
        image.alt = document.title;
        image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
        await image.decode();
        main.append(image);
    });
}
