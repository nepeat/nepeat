export const SETTLE_MS = 4000;
export const HOLD = 0.35;
export const CANVAS_MAX_NODES = 1500;
export const CANVAS_MAX_EDGES = 4000;

export function cooling(k) {
    if (k <= HOLD) return 1;
    if (k >= 1) return 0;
    return 0.5 * (1 + Math.cos(Math.PI * (k - HOLD) / (1 - HOLD)));
}

export function paceAt(k) {
    if (k < 0.32) return { slowDown: 6, steps: 1 };
    if (k < 0.55) return { slowDown: slowDownAt(k, 4), steps: 3 };
    return { slowDown: slowDownAt(k, 2), steps: Infinity };
}

export function slowDownAt(k, base = 1) {
    return base / Math.max(cooling(k), 0.001);
}

export function startPositions(graph, size = 1000) {
    let seed = 0x9e3779b9;
    const random = () => {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        return ((seed >>> 0) % 100000) / 100000;
    };
    const buckets = new Map();
    for (const node of graph.nodes) {
        if (!buckets.has(node.bucket)) buckets.set(node.bucket, []);
        buckets.get(node.bucket).push(node);
    }
    const keys = [...buckets.keys()].sort((a, b) => (a === -1 ? 1 : b === -1 ? -1 : a - b));
    const total = Math.max(1, graph.nodes.length);
    const maxRadius = size * 0.75;
    const discs = [];
    let inner = 0;
    for (const key of keys) {
        const members = buckets.get(key);
        const radius = Math.max(1, Math.sqrt(members.length / total) * maxRadius);
        discs.push({ members, radius });
        inner += radius * 0.45;
    }
    inner /= Math.max(1, discs.length);
    let distance = 0;
    for (const disc of discs) {
        const angle = distance * 2.399963229728653;
        const cx = Math.cos(angle) * distance;
        const cy = Math.sin(angle) * distance;
        distance += disc.radius + inner * 0.35;
        const n = disc.members.length;
        disc.members.forEach((node, index) => {
            const r = disc.radius * Math.sqrt((index + 0.5) / n);
            const a = index * 2.399963229728653 + random() * 0.05;
            node.x = cx + Math.cos(a) * r;
            node.y = cy + Math.sin(a) * r;
        });
    }
    let extent = 0;
    for (const node of graph.nodes) extent = Math.max(extent, Math.abs(node.x), Math.abs(node.y));
    const scale = extent > 0 ? (size / extent) * 1.6 : 1;
    for (const node of graph.nodes) {
        node.x *= scale;
        node.y *= scale;
    }
    return graph.nodes;
}
