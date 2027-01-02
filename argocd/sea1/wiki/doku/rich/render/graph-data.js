export const LIMITS = Object.freeze({
    bytes: 524288,
    nodes: 10000,
    edges: 50000,
    id: 64,
    label: 120,
    edgeLabel: 80,
    group: 40,
    link: 2000,
    details: 8,
    detailName: 40,
    detailValue: 300,
    shownGroups: 11,
    tableRows: 200
});


export const PALETTE = Object.freeze({
    light: ['#0b5cad', '#1f6b45', '#b96713', '#7a3fa0', '#b3261e', '#0f7f8c', '#8a6d00', '#c2407a', '#3d5afe', '#6b4e2e', '#5b8c00'],
    dark: ['#8cc4ff', '#7fd4a8', '#f5bd5c', '#d3a6f0', '#ff9d94', '#6fd6e0', '#e8d06a', '#f29ac0', '#9aa8ff', '#c9a883', '#b4d96b']
});
export const NEUTRAL = Object.freeze({ light: '#536064', dark: '#a0adb0' });
export const OTHER = Object.freeze({ light: '#8b979a', dark: '#6b7a7d' });

const COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const WIKI = /^[a-z0-9_.-]+(?::[a-z0-9_.-]+)*(?:#[a-z0-9_-]+)?$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const SPACE = /\s/;

export class GraphError extends Error {
    constructor(errors) {
        super(errors[0]);
        this.errors = errors;
    }
}

const chars = value => [...value].length;
const clip = value => {
    const text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
    return chars(text) > 40 ? [...text].slice(0, 40).join('') + '…' : text;
};
export const group = number => String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

function rgb(color) {
    const hex = color.slice(1);
    const full = hex.length === 3 ? hex.split('').map(c => c + c).join('') : hex;
    return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16));
}

export function mixHex(a, b, t) {
    const ca = rgb(a);
    const cb = rgb(b);
    return '#' + ca.map((value, i) => Math.round(value + (cb[i] - value) * t).toString(16).padStart(2, '0')).join('');
}

export function validLink(href, max = LIMITS.link) {
    if (typeof href !== 'string' || !href.length || href.length > max || CONTROL.test(href) || SPACE.test(href)) return false;
    if (/^https?:\/\//i.test(href)) {
        try {
            const url = new URL(href);
            return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
        } catch {
            return false;
        }
    }
    return WIKI.test(href);
}

function readId(value, limit) {
    if (typeof value === 'number') {
        if (!Number.isInteger(value) || Math.abs(value) > 1e15) return null;
        return String(value);
    }
    if (typeof value !== 'string' || !chars(value) || chars(value) > limit || CONTROL.test(value)) return null;
    return value;
}

const readColor = value => typeof value === 'string' && COLOR.test(value) ? value : null;

function readNumber(value, low, high, lowOpen = false) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    if (lowOpen ? value <= low : value < low) return false;
    return value <= high;
}

const readText = (value, max) => typeof value === 'string' && !CONTROL.test(value) && chars(value) <= max;

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);

export function graphData(text, limits = LIMITS) {
    const errors = [];
    if (typeof text !== 'string') throw new GraphError(['expected the graph text']);
    const bytes = new TextEncoder().encode(text).length;
    if (bytes > limits.bytes) throw new GraphError([`${group(bytes)} bytes; the limit for one block is ${group(limits.bytes)} bytes`]);
    let root;
    try {
        root = JSON.parse(text);
    } catch {
        throw new GraphError(['not valid JSON']);
    }

    let rawNodes = null;
    let rawEdges;
    let directedDefault = false;
    if (Array.isArray(root)) {
        rawEdges = root;
    } else if (isObject(root)) {
        for (const key of Object.keys(root)) {
            if (!['nodes', 'edges', 'directed'].includes(key)) errors.push(`unknown field "${clip(key)}"`);
        }
        if (root.directed !== undefined) {
            if (typeof root.directed === 'boolean') directedDefault = root.directed;
            else errors.push('"directed" must be true or false');
        }
        if (root.nodes !== undefined) {
            if (Array.isArray(root.nodes)) rawNodes = root.nodes;
            else errors.push('"nodes" must be a list');
        }
        if (root.edges !== undefined) {
            if (Array.isArray(root.edges)) rawEdges = root.edges;
            else errors.push('"edges" must be a list');
        }
        if (rawNodes === null && rawEdges === undefined) {
            errors.push('expected an object with "nodes" and "edges", or a list of edges');
        }
    } else {
        errors.push('expected an object with "nodes" and "edges", or a list of edges');
    }
    if (rawNodes && rawNodes.length > limits.nodes) errors.push(`${group(rawNodes.length)} nodes; the limit is ${group(limits.nodes)}`);
    if (rawEdges && rawEdges.length > limits.edges) errors.push(`${group(rawEdges.length)} edges; the limit is ${group(limits.edges)}`);
    if (errors.length) throw new GraphError(errors);

    const nodes = [];
    const byId = new Map();
    const nodeKeys = ['id', 'label', 'group', 'size', 'color', 'colour', 'link', 'details'];
    const edgeKeys = ['source', 'target', 'label', 'directed', 'weight', 'color', 'colour'];
    const where = (kind, index, id) => `${kind}[${index}]${id === undefined ? '' : ` (id "${clip(id)}")`}`;

    const addNode = (raw, index) => {
        const place = `nodes[${index}]`;
        if (!isObject(raw)) {
            errors.push(`${place}: expected an object with an "id"`);
            return;
        }
        const id = readId(raw.id, limits.id);
        if (id === null) {
            errors.push(`${place}: "id" must be a string of 1 to ${limits.id} characters or an integer`);
            return;
        }
        const at = where('nodes', index, id);
        for (const key of Object.keys(raw)) {
            if (!nodeKeys.includes(key)) errors.push(`${at}: unknown field "${clip(key)}"`);
        }
        if (byId.has(id)) {
            errors.push(`${at}: id "${clip(id)}" is already used by nodes[${byId.get(id)}]`);
            return;
        }
        if (nodes.length >= limits.nodes) {
            if (!errors.some(error => error.includes('nodes; the limit is'))) errors.push(`${group(limits.nodes + 1)} nodes; the limit is ${group(limits.nodes)}`);
            return;
        }
        const node = { id, label: id, group: null, size: null, color: null, link: null, details: [], index };
        let ok = true;
        if (raw.label !== undefined) {
            if (readText(raw.label, limits.label)) node.label = raw.label;
            else { errors.push(`${at}: "label" must be text of up to ${limits.label} characters`); ok = false; }
        }
        if (raw.group !== undefined) {
            if (readText(raw.group, limits.group) && chars(raw.group) > 0) node.group = raw.group;
            else { errors.push(`${at}: "group" must be text of 1 to ${limits.group} characters`); ok = false; }
        }
        if (raw.size !== undefined) {
            if (readNumber(raw.size, 1, 10)) node.size = raw.size;
            else { errors.push(`${at}: "size" must be a number from 1 to 10`); ok = false; }
        }
        for (const key of ['color', 'colour']) {
            if (raw[key] !== undefined) {
                const color = readColor(raw[key]);
                if (color) node.color = color;
                else { errors.push(`${at}: "${key}" must be a colour like "#356396"`); ok = false; }
            }
        }
        if (raw.link !== undefined) {
            if (validLink(raw.link, limits.link)) node.link = raw.link;
            else { errors.push(`${at}: "link" must be an http or https address or a wiki page such as "ns:page"`); ok = false; }
        }
        if (raw.details !== undefined) {
            const entries = isObject(raw.details) ? Object.entries(raw.details) : null;
            if (!entries || entries.length > limits.details) {
                errors.push(`${at}: "details" must be an object of up to ${limits.details} names with text, number or true/false values`);
                ok = false;
            } else {
                for (const [name, value] of entries) {
                    const entryAt = `${at}.details.${clip(name)}`;
                    if (!name.length || chars(name) > limits.detailName || CONTROL.test(name)) {
                        errors.push(`${entryAt}: detail name must be text of 1 to ${limits.detailName} characters`);
                        ok = false;
                    } else if (typeof value === 'number' ? !Number.isFinite(value) : typeof value === 'boolean' ? false : !readText(value, limits.detailValue)) {
                        errors.push(`${entryAt}: detail value must be text of up to ${limits.detailValue} characters, a number or true/false`);
                        ok = false;
                    } else {
                        node.details.push({ name, value: String(value) });
                    }
                }
            }
        }
        if (!ok) return;
        byId.set(id, index);
        nodes.push(node);
    };

    if (rawNodes) rawNodes.forEach((raw, index) => addNode(raw, index));

    const edges = [];
    const readEnd = (value, index, field) => {
        const id = readId(value, limits.id);
        if (id === null) {
            errors.push(`edges[${index}]: "${field}" must be a node id`);
            return null;
        }
        return id;
    };
    (rawEdges || []).forEach((raw, index) => {
        const place = `edges[${index}]`;
        let source, target, label = null, directed = directedDefault, weight = 1, color = null;
        let ok = true;
        if (Array.isArray(raw)) {
            if (raw.length < 2 || raw.length > 3) {
                errors.push(`${place}: expected [source, target], [source, target, label] or an object with "source" and "target"`);
                return;
            }
            source = readEnd(raw[0], index, 'source');
            target = readEnd(raw[1], index, 'target');
            if (raw.length === 3) {
                if (readText(raw[2], limits.edgeLabel)) label = raw[2];
                else { errors.push(`${place}: "label" must be text of up to ${limits.edgeLabel} characters`); ok = false; }
            }
        } else if (isObject(raw)) {
            for (const key of Object.keys(raw)) {
                if (!edgeKeys.includes(key)) { errors.push(`${place}: unknown field "${clip(key)}"`); ok = false; }
            }
            source = readEnd(raw.source, index, 'source');
            target = readEnd(raw.target, index, 'target');
            if (raw.label !== undefined) {
                if (readText(raw.label, limits.edgeLabel)) label = raw.label;
                else { errors.push(`${place}: "label" must be text of up to ${limits.edgeLabel} characters`); ok = false; }
            }
            if (raw.directed !== undefined) {
                if (typeof raw.directed === 'boolean') directed = raw.directed;
                else { errors.push(`${place}: "directed" must be true or false`); ok = false; }
            }
            if (raw.weight !== undefined) {
                if (readNumber(raw.weight, 0, 1000, true)) weight = raw.weight;
                else { errors.push(`${place}: "weight" must be a number above 0 and at most 1000`); ok = false; }
            }
            for (const key of ['color', 'colour']) {
                if (raw[key] !== undefined) {
                    const value = readColor(raw[key]);
                    if (value) color = value;
                    else { errors.push(`${place}: "${key}" must be a colour like "#356396"`); ok = false; }
                }
            }
        } else {
            errors.push(`${place}: expected [source, target], [source, target, label] or an object with "source" and "target"`);
            return;
        }
        if (source === null || target === null) return;
        if (rawNodes === null) {
            for (const id of [source, target]) {
                if (byId.has(id)) continue;
                if (nodes.length >= limits.nodes) {
                    if (!errors.some(error => error.includes('nodes; the limit is'))) errors.push(`${group(limits.nodes + 1)} nodes; the limit is ${group(limits.nodes)}`);
                    return;
                }
                byId.set(id, nodes.length);
                nodes.push({ id, label: id, group: null, size: null, color: null, link: null, details: [], index: nodes.length });
            }
        } else {
            for (const [id, field] of [[source, 'source'], [target, 'target']]) {
                if (!byId.has(id)) {
                    errors.push(`${place}: ${field} "${clip(id)}" is not in "nodes"`);
                    ok = false;
                }
            }
        }
        if (!ok) return;
        edges.push({ source, target, label, directed, weight, color });
    });

    if (!nodes.length && !errors.length) errors.push('no nodes');
    if (errors.length) throw new GraphError(errors);
    return finish(nodes, edges, directedDefault, limits);
}

export function finish(nodes, edges, directedDefault, limits = LIMITS) {
    const groups = [];
    const groupIndex = new Map();
    for (const node of nodes) {
        if (node.group !== null && !groupIndex.has(node.group)) {
            groupIndex.set(node.group, groups.length);
            groups.push(node.group);
        }
    }
    const degree = new Map(nodes.map(node => [node.id, 0]));
    for (const edge of edges) {
        degree.set(edge.source, degree.get(edge.source) + 1);
        degree.set(edge.target, degree.get(edge.target) + 1);
    }
    const shown = groups.slice(0, limits.shownGroups);
    const buckets = shown.slice();
    if (groups.length > limits.shownGroups) buckets.push(null);
    for (const node of nodes) {
        node.degree = degree.get(node.id);
        node.bucket = node.group === null ? -1 : groupIndex.get(node.group) < limits.shownGroups ? groupIndex.get(node.group) : shown.length;
        node.sizePx = node.size === null ? Math.min(16, 4 + 2 * Math.sqrt(node.degree)) : 4 + (node.size - 1) * (16 / 9);
    }
    const counts = new Array(buckets.length).fill(0);
    for (const node of nodes) if (node.bucket >= 0) counts[node.bucket]++;
    return {
        nodes,
        edges,
        groups: buckets.map((name, index) => ({ name: name === null ? 'Other' : name, key: name, count: counts[index] })),
        directed: directedDefault,
        degrees: degree,
        colorOf(node, scheme) {
            if (typeof node.color === 'string') return node.color;
            if (node.bucket < 0) return NEUTRAL[scheme];
            return node.bucket < shown.length ? PALETTE[scheme][node.bucket] : OTHER[scheme];
        }
    };
}
