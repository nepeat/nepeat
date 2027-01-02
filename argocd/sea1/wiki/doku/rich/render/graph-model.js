import Graph from 'graphology';

export function createModel(data) {
    const keyOf = id => 'n' + id;
    const byKey = new Map(data.nodes.map(node => [keyOf(node.id), node]));
    const edges = data.edges.map((edge, index) => ({
        source: edge.source,
        target: edge.target,
        label: edge.label,
        directed: edge.directed,
        weight: edge.weight,
        color: edge.color,
        index,
        key: 'e' + index,
        sourceKey: keyOf(edge.source),
        targetKey: keyOf(edge.target)
    }));
    const edgesByKey = new Map(edges.map(edge => [edge.key, edge]));
    const adj = new Map();
    for (const node of data.nodes) adj.set(keyOf(node.id), []);
    for (const edge of edges) {
        adj.get(edge.sourceKey).push({ key: edge.targetKey, edgeKey: edge.key });
        if (edge.sourceKey !== edge.targetKey) adj.get(edge.targetKey).push({ key: edge.sourceKey, edgeKey: edge.key });
    }
    const incident = new Map();
    for (const edge of edges) {
        if (!incident.has(edge.sourceKey)) incident.set(edge.sourceKey, []);
        if (!incident.has(edge.targetKey)) incident.set(edge.targetKey, []);
        incident.get(edge.sourceKey).push(edge);
        if (edge.targetKey !== edge.sourceKey) incident.get(edge.targetKey).push(edge);
    }
    return { keyOf, byKey, edges, edgesByKey, adj, incident };
}

export function focusFor(model, activeKey) {
    const nodes = new Set([activeKey]);
    const edges = new Set();
    const links = model.adj.get(activeKey) || [];
    for (const link of links) {
        nodes.add(link.key);
        edges.add(link.edgeKey);
    }
    return { active: activeKey, nodes, edges };
}

export function buildGraph(data, model) {
    const graph = new Graph({ multi: true, type: 'mixed' });
    for (const node of data.nodes) {
        graph.addNode(model.keyOf(node.id), { x: node.x, y: node.y, size: node.sizePx, label: node.label, fixed: false });
    }
    for (const edge of model.edges) {
        const attrs = { weight: edge.weight, label: edge.label ?? '' };
        if (edge.directed) graph.addDirectedEdgeWithKey(edge.key, edge.sourceKey, edge.targetKey, attrs);
        else graph.addUndirectedEdgeWithKey(edge.key, edge.sourceKey, edge.targetKey, attrs);
    }
    return graph;
}
