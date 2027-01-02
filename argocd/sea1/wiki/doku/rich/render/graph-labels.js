export function drawLabels(ctx, state, positions, width, height, zoom) {
    const { model, palette, focus } = state;
    const occupied = [];
    const visible = [];
    for (const [key, p] of positions) {
        if (palette.nodes.get(key).hidden) continue;
        const { x, y, radius } = p;
        if (x < 0 || y < 0 || x > width || y > height) continue;
        occupied.push({ x, y, w: radius + 2, h: radius + 2 });
        if (!focus || focus.nodes.has(key)) visible.push(key);
    }
    function place(lines, x, y, w, h, color) {
        if (x - w < 8 || x + w > width - 8 || y - h < 8 || y + h > height - 8) return false;
        if (occupied.some(b => Math.abs(x - b.x) < w + b.w && Math.abs(y - b.y) < h + b.h)) return false;
        occupied.push({ x, y, w, h });
        ctx.fillStyle = palette.theme.surface + 'ed';
        ctx.fillRect(x - w, y - h, w * 2, h * 2);
        ctx.fillStyle = color;
        lines.forEach((line, i) => ctx.fillText(line, x, y + (i - (lines.length - 1) / 2) * 15));
        return true;
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = width < 550 ? '12px system-ui, sans-serif' : '13px system-ui, sans-serif';
    visible.sort((a, b) => b === focus?.active ? 1 : a === focus?.active ? -1 :
        model.byKey.get(b).degree - model.byKey.get(a).degree);
    for (const key of visible) {
        const { x, y, radius } = positions.get(key);
        const label = model.byKey.get(key).label;
        const pad = radius + 4;
        const variants = [[label]];
        const mid = Math.floor(label.length / 2);
        const before = label.lastIndexOf(' ', mid), after = label.indexOf(' ', mid);
        const split = after < 0 || (before >= 0 && mid - before < after - mid) ? before : after;
        if (split > 0) variants.push([label.slice(0, split), label.slice(split + 1)]);
        const chars = Array.from(label);
        if (chars.length > 18) variants.push([chars.slice(0, 8).join('') + '…' + chars.slice(-9).join('')]);
        for (const lines of variants) {
            const w = Math.max(...lines.map(line => ctx.measureText(line).width)) / 2 + 3;
            const h = lines.length === 1 ? 10 : 17;
            const at = (cx, cy) => place(lines, cx, cy, w, h, palette.theme.ink);
            const up = y - pad - h, down = y + pad + h;
            const left = x - pad - w, right = x + pad + w;
            if (at(right, y) || at(left, y) || at(x, down) || at(x, up) ||
                at(x + w, up) || at(x - w, up) || at(x + w, down) || at(x - w, down) ||
                at(left, y - h) || at(right, y - h) || at(left, y + h) || at(right, y + h)) break;
        }
    }
    if (!focus && zoom < 1.6 && model.edges.length > 20) return;
    ctx.font = '11px system-ui, sans-serif';
    const edges = focus ? model.incident.get(focus.active) ?? [] : model.edges;
    for (const edge of edges.slice(0, 500)) {
        if (!edge.label || palette.edges.get(edge.key).hidden) continue;
        const a = positions.get(edge.sourceKey), b = positions.get(edge.targetKey);
        const w = ctx.measureText(edge.label).width / 2 + 3;
        if (Math.hypot(a.x - b.x, a.y - b.y) < 2 * w + a.radius + b.radius) continue;
        for (const t of [0.5, 0.35, 0.65]) {
            if (place([edge.label], a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, w, 8, palette.theme.quiet)) break;
        }
    }
}
