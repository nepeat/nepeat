import { mixHex } from './graph-data.js';

export const THEME = Object.freeze({
    light: { surface: '#ffffff', ink: '#14181a', quiet: '#536064', line: '#cdd4d5', ground: '#e9ecec', fill: '#dde2e2', accent: '#0b5cad', warn: '#8a5200' },
    dark: { surface: '#1b2123', ink: '#edf1f1', quiet: '#a0adb0', line: '#333c3f', ground: '#111516', fill: '#283033', accent: '#8cc4ff', warn: '#f5bd5c' }
});

export function paletteFor(data, model, scheme, hidden) {
    const theme = THEME[scheme];
    const dim = scheme === 'light' ? '#ffffff' : '#1b2123';
    const nodes = new Map();
    for (const node of data.nodes) {
        const key = model.keyOf(node.id);
        const color = data.colorOf(node, scheme);
        nodes.set(key, { color, dimmed: mixHex(color, dim, 0.82), hidden: node.group !== null && hidden.has(node.bucket) });
    }
    const edgeBase = scheme === 'light' ? '#8a989c' : '#62716f';
    const edges = new Map();
    for (const edge of model.edges) {
        const color = edge.color || edgeBase;
        edges.set(edge.key, {
            color,
            dimmed: mixHex(color, dim, 0.86),
            hidden: nodes.get(edge.sourceKey).hidden || nodes.get(edge.targetKey).hidden,
            weight: edge.weight,
            label: edge.label ?? '',
            directed: edge.directed
        });
    }
    return { theme, nodes, edges };
}
