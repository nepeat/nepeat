import { instance } from '@viz-js/viz';
import { diagram } from './frame.js';

diagram(async text => {
    const viz = await instance();
    return viz.renderString(text, { format: 'svg', engine: 'dot', graphAttributes: { bgcolor: 'transparent' } });
});
