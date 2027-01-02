import katex from 'katex';
import 'katex/dist/katex.css';
import { render } from './frame.js';

render((text, main) => {
    katex.render(text, main, {
        displayMode: true,
        trust: false,
        strict: 'error',
        maxExpand: 500,
        maxSize: 20
    });
});
