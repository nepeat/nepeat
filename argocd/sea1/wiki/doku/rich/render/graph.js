import Sigma from 'sigma';
import { extremityArrow } from 'sigma/rendering';
import { DEFAULT_PRIMITIVES } from 'sigma/primitives';
import { ForceAtlas2GPULayout } from '@sigma/layout-fa2-gpu';
import iterate from 'graphology-layout-forceatlas2/iterate.js';
import helpers from 'graphology-layout-forceatlas2/helpers.js';
import { graphData, GraphError, LIMITS, PALETTE, NEUTRAL, OTHER } from './graph-data.js';
import {
    SETTLE_MS, paceAt, READABLE_NODES, spread,
    CANVAS_MAX_NODES, CANVAS_MAX_EDGES, startPositions
} from './graph-layout.js';
import { drawLabels } from './graph-labels.js';
import { createModel, focusFor, buildGraph } from './graph-model.js';
import { THEME, paletteFor } from './graph-style.js';

const PPN = 10;
const HOVER_LIMIT = 5000;
const LABEL_CELL = 150;
const MAX_CONTEXT_LOSSES = 3;
const SVG = 'http://www.w3.org/2000/svg';

const ICONS = {
    fit: ['M4 9V4h5', 'M15 4h5v5', 'M20 15v5h-5', 'M9 20H4v-5'],
    play: ['M8 5l11 7-11 7z'],
    stop: ['M7 7h10v10H7z'],
    move: ['M5 9l-2 3 2 3', 'M3 12h18', 'M19 9l2 3-2 3', 'M9 5l3-2 3 2', 'M12 3v18', 'M9 19l3 2 3-2'],
    groups: ['M5 6h.01', 'M5 12h.01', 'M5 18h.01', 'M9 6h11', 'M9 12h11', 'M9 18h11'],
    full: ['M14 4h6v6', 'M20 4l-7 7', 'M10 20H4v-6', 'M4 20l7-7'],
    close: ['M6 6l12 12', 'M18 6L6 18']
};

function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (key === 'text') node.textContent = value;
        else if (key === 'class') node.className = value;
        else if (key === 'style') node.style.cssText = value;
        else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value);
    }
    for (const child of children) if (child) node.append(child);
    return node;
}

function icon(name, size = 20) {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', size);
    svg.setAttribute('height', size);
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of ICONS[name]) {
        const path = document.createElementNS(SVG, 'path');
        path.setAttribute('d', d);
        svg.append(path);
    }
    return svg;
}

function edgeSize(weight) {
    return Math.min(4, 1 + 0.6 * Math.sqrt(weight));
}

function getWeight(edge, attr) {
    return typeof attr.weight === 'number' ? attr.weight : 1;
}

class CpuLayout {
    constructor(graph, nodes) {
        this.graph = graph;
        this.barnesHut = nodes > 500;
        this.settings = {
            adjustSizes: false,
            barnesHutOptimize: this.barnesHut,
            barnesHutTheta: 0.5,
            linLogMode: false,
            outboundAttractionDistribution: false,
            edgeWeightInfluence: 1,
            scalingRatio: 10,
            strongGravityMode: nodes > 2000,
            gravity: 1,
            slowDown: 1 + Math.log(Math.max(2, nodes))
        };
        this.rebuild();
    }

    rebuild() {
        this.matrices = helpers.graphToByteArrays(this.graph, getWeight);
        this.offset = new Map();
        let i = 0;
        this.graph.forEachNode(key => {
            this.offset.set(key, i * PPN);
            i++;
        });
    }

    setFixed(key, fixed) {
        const offset = this.offset.get(key);
        if (offset === undefined) return;
        this.matrices.nodes[offset + 9] = fixed ? 1 : 0;
    }

    setPosition(key, position) {
        const offset = this.offset.get(key);
        if (offset === undefined) return;
        this.matrices.nodes[offset] = position.x;
        this.matrices.nodes[offset + 1] = position.y;
    }

    position(key) {
        const offset = this.offset.get(key);
        if (offset === undefined) return { x: 0, y: 0 };
        return { x: this.matrices.nodes[offset], y: this.matrices.nodes[offset + 1] };
    }

    step(count, slowDown) {
        this.settings.slowDown = slowDown;
        for (let i = 0; i < count; i++) iterate(this.settings, this.matrices.nodes, this.matrices.edges);
    }

    apply() {
        helpers.assignLayoutChanges(this.graph, this.matrices.nodes);
    }

    bounds() {
        const m = this.matrices.nodes;
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (let o = 0; o < m.length; o += PPN) {
            if (m[o] < minX) minX = m[o];
            if (m[o] > maxX) maxX = m[o];
            if (m[o + 1] < minY) minY = m[o + 1];
            if (m[o + 1] > maxY) maxY = m[o + 1];
        }
        if (!isFinite(minX)) return { x: [-1, 1], y: [-1, 1] };
        return { x: [minX, maxX], y: [minY, maxY] };
    }
}

function runSteps(cpu, slowDown, steps, gap) {
    const start = performance.now();
    const frame = Math.min(200, Math.max(16, gap));
    const wanted = steps * Math.round(frame / 16);
    let done = 0;
    do {
        cpu.step(1, slowDown);
        done++;
    } while (done < wanted && performance.now() - start < frame / 2);
}

class SigmaBackend {
    constructor(mode, container, state) {
        this.mode = mode;
        this.state = state;
        this.container = container;
        this.cpuRunning = false;
        this.cpuRaf = 0;
        this.cpuLast = 0;
        this.cpuSlowDown = 1;
        this.cpuSteps = Infinity;
        this.graph = buildGraph(state.data, state.model);
        this.layout = null;
        this.cpu = null;
        this.destroyed = false;
        this.fitRatio = 1;
        this.pxPerFramed = 1;
        this.frames = 0;
        this.paced = 0;
        this.sizeScale = 1;

        const nodes = state.data.nodes.length;
        const edges = state.model.edges.length;
        this.settings = {
            gestureTarget: 'shared',
            autoRescale: 'once',
            enableCameraRotation: false,
            enableCameraMouseRotation: false,
            enableNodeDrag: true,
            labelDensity: 0.5,
            labelGridCellSize: LABEL_CELL,
            labelRenderedSizeThreshold: 2,
            zoomToSizeRatioFunction: ratio => Math.sqrt(ratio / this.fitRatio) / this.sizeScale,
            renderLabels: !state.readable,
            renderEdgeLabels: !state.readable && edges <= 500,
            hideEdgesOnMove: edges > 20000,
            hideLabelsOnMove: nodes > 20000,
            itemSizesReference: 'screen',
            minEdgeThickness: 0.5,
            minCameraRatio: state.readable ? 0.0001 : 0.01,
            maxCameraRatio: 4,
            stagePadding: 24,
            allowInvalidContainer: true,
            sharedGestureWheelMessage: 'Hold Ctrl and scroll to zoom the graph',
            sharedGestureAppleWheelMessage: 'Hold ⌘ and scroll to zoom the graph',
            sharedGestureTouchMessage: 'Use two fingers to zoom the graph'
        };

        const nodeReducer = (key, data) => this.reduceNode(key, data);
        const edgeReducer = (key, data) => this.reduceEdge(key, data);

        this.renderer = new Sigma(this.graph, container, {
            settings: this.settings,
            primitives: {
                ...DEFAULT_PRIMITIVES,
                edges: { ...DEFAULT_PRIMITIVES.edges, extremities: [extremityArrow({ lengthRatio: 8, widthRatio: 6 })] }
            },
            nodeReducer,
            edgeReducer
        });

        if (state.readable) {
            const canvas = el('canvas', { class: 'labels', 'aria-hidden': 'true' });
            container.append(canvas);
            this.labels = canvas.getContext('2d');
        }
        this.renderer.on('afterRender', () => {
            this.frames++;
            if (this.labels) this.drawNames();
        });

        if (mode === 'gpu') {
            this.layout = new ForceAtlas2GPULayout(this.renderer, {
                gravity: 1,
                scalingRatio: 10,
                strongGravityMode: nodes > 2000,
                edgeWeightInfluence: 1,
                backportInterval: 100
            });
            this.renderer.setSettings({
                getNodeDragPosition: node => this.layout.getNodePosition(node),
                setNodeDragPosition: (node, position) => this.layout.setNodePosition(node, position)
            });
        } else {
            this.cpu = new CpuLayout(this.graph, nodes);
            this.cpuBase = 1 + Math.log(Math.max(2, nodes));
            this.renderer.setSettings({
                getNodeDragPosition: node => this.cpu.position(node),
                setNodeDragPosition: (node, position) => {
                    this.graph.mergeNodeAttributes(node, { x: position.x, y: position.y });
                    this.cpu.setPosition(node, position);
                }
            });
        }

        this.renderer.on('enterNode', ({ node, event }) => {
            if (nodes > HOVER_LIMIT) return;
            if (event && event.original && event.original.touches) return;
            this.state.hovered = node;
            this.state.applyFocus();
        });
        this.renderer.on('leaveNode', ({ node }) => {
            if (this.state.hovered === node) {
                this.state.hovered = null;
                this.state.applyFocus();
            }
        });
        this.renderer.on('leaveStage', () => {
            if (this.state.hovered !== null) {
                this.state.hovered = null;
                this.state.applyFocus();
            }
        });
        this.renderer.on('clickNode', ({ node }) => {
            this.state.selected = node;
            this.state.hovered = null;
            this.state.applyFocus();
        });
        this.renderer.on('clickStage', () => {
            if (this.state.selected !== null || this.state.hovered !== null) {
                this.state.selected = null;
                this.state.hovered = null;
                this.state.applyFocus();
            }
        });
        this.renderer.on('nodeDragStart', ({ allDraggedNodes, event }) => {
            if (this.settings.gestureTarget === 'shared' && event && event.original && event.original.touches) {
                event.preventSigmaDefault();
                return;
            }
            this.state.dragging = true;
            cancelAnimationFrame(this.transition);
            this.original = null;
            if (this.mode === 'gpu') {
                for (const n of allDraggedNodes) this.layout.setNodeFixed(n, true);
                this.layout.setSettings({ slowDown: 3, iterationsPerFrame: 2 });
                this.layout.start();
            } else {
                for (const n of allDraggedNodes) this.cpu.setFixed(n, true);
                this.cpuRunning = true;
                this.cpuSlowDown = 3;
                this.cpuSteps = 2;
                this.scheduleCpu();
            }
        });
        this.renderer.on('nodeDragEnd', ({ allDraggedNodes }) => {
            this.state.dragging = false;
            if (this.mode === 'gpu') {
                for (const n of allDraggedNodes) this.layout.setNodeFixed(n, false);
            } else {
                for (const n of allDraggedNodes) this.cpu.setFixed(n, false);
            }
            this.state.resumeAfterDrag();
        });
        this.renderer.on('webglContextLost', () => {
            this.state.contextLost();
        });
        container.addEventListener('wheel', event => {
            if (event.ctrlKey || event.metaKey || this.settings.gestureTarget === 'graph') this.state.userMoved = true;
        }, { passive: true });
        container.addEventListener('pointermove', event => {
            if (event.buttons && event.pointerType === 'mouse') this.state.userMoved = true;
        });
        container.addEventListener('touchmove', event => {
            if (event.touches.length > 1 || this.settings.gestureTarget === 'graph') this.state.userMoved = true;
        }, { passive: true });
    }

    drawNames() {
        const ctx = this.labels;
        const { width, height } = this.renderer.getDimensions();
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        if (ctx.canvas.width !== Math.round(width * dpr) || ctx.canvas.height !== Math.round(height * dpr)) {
            ctx.canvas.width = Math.round(width * dpr);
            ctx.canvas.height = Math.round(height * dpr);
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);
        if (this.layout?.isRunning() || this.cpuRunning) return;
        const positions = new Map();
        this.graph.forEachNode((key, attr) => {
            const p = this.renderer.graphToViewport(attr);
            p.radius = this.renderer.scaleSize(this.renderer.getNodeDisplayData(key).size);
            positions.set(key, p);
        });
        drawLabels(ctx, this.state, positions, width, height, this.fitRatio / this.renderer.getCamera().ratio);
    }

    reframe(duration) {
        cancelAnimationFrame(this.transition);
        const { width, height } = this.renderer.getDimensions();
        this.original ??= this.graph.mapNodes((key, { x, y, size }) => ({ x, y, size }));
        const points = spread(this.original, width, height);
        const start = performance.now();
        const frame = () => {
            const t = duration ? Math.min(1, (performance.now() - start) / duration) : 1;
            const k = 1 - (1 - t) ** 2;
            let i = 0;
            this.graph.updateEachNodeAttributes((key, attr) => {
                const from = this.original[i], to = points[i++];
                const x = from.x + (to.x - from.x) * k;
                const y = from.y + (to.y - from.y) * k;
                this.cpu?.setPosition(key, { x, y });
                return { ...attr, x, y };
            }, { attributes: ['x', 'y'] });
            if (t < 1) this.transition = requestAnimationFrame(frame);
        };
        frame();
        this.fit(duration, points);
    }

    reduceNode(key, data) {
        const p = this.state.palette.nodes.get(key);
        const node = this.state.model.byKey.get(key);
        const out = {
            color: p.color,
            size: node.sizePx,
            label: node.label,
            labelColor: this.state.palette.theme.ink,
            labelSize: 13,
            labelFont: 'system-ui, sans-serif',
            labelBackgroundColor: this.state.palette.theme.surface + 'cc',
            labelBackgroundPadding: 2,
            labelVisibility: 'auto',
            backdropVisibility: 'hidden',
            visibility: p.hidden ? 'hidden' : 'visible'
        };
        const focus = this.state.focus;
        if (focus) {
            if (focus.nodes.has(key)) {
                out.labelVisibility = 'visible';
                if (key === focus.active) out.size = node.sizePx * 1.3;
            } else {
                out.color = p.dimmed;
                out.labelVisibility = 'hidden';
            }
        }
        return out;
    }

    reduceEdge(key, data) {
        const e = this.state.palette.edges.get(key);
        const out = {
            color: e.color,
            size: edgeSize(e.weight),
            head: e.directed ? 'arrow' : 'none',
            visibility: e.hidden ? 'hidden' : 'visible',
            label: e.label,
            labelColor: this.state.palette.theme.ink,
            labelSize: 11,
            labelVisibility: 'auto'
        };
        const focus = this.state.focus;
        if (focus) {
            if (focus.edges.has(key)) {
                out.labelVisibility = 'visible';
                out.size = edgeSize(e.weight) + 0.6;
            } else {
                out.color = e.dimmed;
                out.labelVisibility = 'hidden';
            }
        }
        return out;
    }

    refreshAll() {
        this.renderer.refresh({ schedule: true });
    }

    applyPalette() {
        this.refreshAll();
    }

    applyFocus() {
        this.refreshAll();
    }

    setGestureTarget(target) {
        this.settings.gestureTarget = target;
        this.renderer.setSetting('gestureTarget', target);
    }

    resize() {
        this.renderer.resize();
        this.refreshAll();
    }

    broken() {
        return this.mode === 'gpu' && !this.graph.everyNode((node, attr) => Number.isFinite(attr.x) && Number.isFinite(attr.y));
    }

    graphBounds() {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        this.graph.forEachNode((node, attr) => {
            if (typeof attr.x !== 'number' || typeof attr.y !== 'number') return;
            if (attr.x < minX) minX = attr.x;
            if (attr.x > maxX) maxX = attr.x;
            if (attr.y < minY) minY = attr.y;
            if (attr.y > maxY) maxY = attr.y;
        });
        if (!isFinite(minX)) return { x: [-1, 1], y: [-1, 1] };
        return { x: [minX, maxX], y: [minY, maxY] };
    }

    fitTarget(points) {
        const span = values => [Math.min(...values), Math.max(...values)];
        const box = points ? { x: span(points.map(p => p.x)), y: span(points.map(p => p.y)) } : this.graphBounds();
        const dims = this.renderer.getDimensions();
        const pad = this.renderer.getStagePadding();
        const a = this.renderer.graphToFramedGraph({ x: box.x[0], y: box.y[0] });
        const b = this.renderer.graphToFramedGraph({ x: box.x[1], y: box.y[1] });
        const spanX = Math.max(1e-9, Math.abs(b.x - a.x));
        const spanY = Math.max(1e-9, Math.abs(b.y - a.y));
        const labelRoom = this.state.readable ? 0 : Math.min(110, dims.width * 0.18);
        const usableW = Math.max(1, dims.width - pad * 2 - labelRoom);
        const usableH = Math.max(1, dims.height - pad * 2);
        const nullCamera = { x: 0.5, y: 0.5, ratio: 1, angle: 0 };
        const override = { cameraState: nullCamera, viewportDimensions: dims, graphDimensions: this.renderer.getGraphDimensions(), padding: pad };
        const v1 = this.renderer.framedGraphToViewport({ x: 0.5, y: 0.5 }, override);
        const v2 = this.renderer.framedGraphToViewport({ x: 1.5, y: 0.5 }, override);
        const pxPerFramed = Math.max(1e-9, Math.abs(v2.x - v1.x));
        this.pxPerFramed = pxPerFramed;
        const ratio = Math.min(4, Math.max(this.settings.minCameraRatio, pxPerFramed * Math.max(spanX / usableW, spanY / usableH) * 1.06));
        const spacing = Math.sqrt(usableW * usableH / Math.max(1, this.state.data.nodes.length));
        this.sizeScale = this.state.readable ? Math.min(0.76, spacing / 48) : Math.min(1, Math.max(0.12, spacing / 45));
        return { x: (a.x + b.x) / 2 + labelRoom / 2 * ratio / pxPerFramed, y: (a.y + b.y) / 2, ratio };
    }

    fit(duration, points) {
        const target = this.fitTarget(points);
        const camera = this.renderer.getCamera();
        this.renderer.setSettings({
            labelGridCellSize: LABEL_CELL * target.ratio,
            labelDensity: 0.5 * target.ratio * target.ratio
        });
        if (!duration) {
            camera.cancelAnimation();
            this.fitRatio = target.ratio;
            camera.setState(target);
            this.refreshAll();
        } else {
            this.fitRatio = target.ratio;
            camera.animate(target, { duration, easing: 'quadraticOut' });
        }
    }

    follow(duration) {
        const target = this.fitTarget();
        const camera = this.renderer.getCamera();
        const from = camera.getState();
        const part = 0.22;
        const next = {
            x: from.x + (target.x - from.x) * part,
            y: from.y + (target.y - from.y) * part,
            ratio: from.ratio * Math.pow(target.ratio / from.ratio, part)
        };
        this.fitRatio = next.ratio;
        camera.animate(next, { duration, easing: 'linear' });
    }

    centerOn(key, lift) {
        const position = this.mode === 'gpu' ? this.layout.getNodePosition(key) : this.cpu.position(key);
        const { x, y } = this.renderer.graphToFramedGraph(position);
        const camera = this.renderer.getCamera();
        const ratio = Math.min(camera.getState().ratio, this.fitRatio * 0.4);
        camera.animate({ x, y: y - lift * ratio / this.pxPerFramed, ratio }, { duration: 400, easing: 'quadraticOut' });
    }

    startLive() {
        if (this.mode === 'gpu') {
            this.paced = performance.now() - 16;
            this.frames = 1;
            this.pace(0);
            this.layout.start();
        } else {
            this.pace(0);
            this.cpuRunning = true;
            this.scheduleCpu();
        }
    }

    pauseLive() {
        if (this.mode === 'gpu') {
            if (this.layout.isRunning()) this.layout.stop();
        } else {
            this.cpuRunning = false;
            if (this.cpuRaf) cancelAnimationFrame(this.cpuRaf);
            this.cpuRaf = 0;
        }
    }

    resumeLive() {
        if (this.mode === 'gpu') {
            if (!this.layout.isRunning()) this.layout.start();
        } else {
            this.cpuRunning = true;
            this.scheduleCpu();
        }
    }

    stopLive() {
        if (this.mode === 'gpu') {
            if (this.layout.isRunning()) this.layout.stop();
            return;
        }
        this.cpuRunning = false;
        if (this.cpuRaf) cancelAnimationFrame(this.cpuRaf);
        this.cpuRaf = 0;
        if (this.cpu) this.cpu.apply();
    }

    pace(k) {
        const { slowDown, steps } = paceAt(k);
        if (this.mode === 'gpu') {
            const now = performance.now();
            const gap = (now - this.paced) / Math.max(1, this.frames);
            this.paced = now;
            this.frames = 0;
            const perFrame = Math.min(20, Math.max(1, Math.round(steps * Math.min(gap, 400) / 16)));
            this.layout.setSettings({ slowDown, iterationsPerFrame: Number.isFinite(steps) ? perFrame : 'auto' });
        } else {
            this.cpuSlowDown = slowDown;
            this.cpuSteps = steps;
        }
    }

    scheduleCpu() {
        if (this.cpuRaf || !this.cpuRunning || this.destroyed) return;
        this.cpuRaf = requestAnimationFrame(() => {
            this.cpuRaf = 0;
            if (!this.cpuRunning || this.destroyed) return;
            const start = performance.now();
            runSteps(this.cpu, this.cpuSlowDown, this.cpuSteps, start - this.cpuLast);
            this.cpuLast = start;
            this.cpu.apply();
            this.scheduleCpu();
        });
    }

    async settleHeadless(fits) {
        if (this.mode === 'gpu') {
            await this.layout.run({ duration: 1500 });
            if (fits) this.state.fitLayout(0);
            return;
        }
        const start = performance.now();
        while (performance.now() - start < 1500) this.cpu.step(1, this.cpuBase);
        this.cpu.apply();
        if (fits) this.state.fitLayout(0);
    }

    destroy() {
        this.destroyed = true;
        cancelAnimationFrame(this.transition);
        this.cpuRunning = false;
        if (this.cpuRaf) cancelAnimationFrame(this.cpuRaf);
        for (const part of [this.layout, this.renderer]) {
            try {
                part?.kill();
            } catch {
                continue;
            }
        }
    }
}

class CanvasBackend {
    constructor(container, state) {
        this.mode = 'canvas';
        this.state = state;
        this.container = container;
        this.canvas = el('canvas', { class: 'rich-graph-canvas', 'aria-hidden': 'true' });
        container.append(this.canvas);
        this.ctx = this.canvas.getContext('2d');
        this.graph = buildGraph(state.data, state.model);
        this.cpu = new CpuLayout(this.graph, state.data.nodes.length);
        this.cpuBase = 1 + Math.log(Math.max(2, state.data.nodes.length));
        this.running = false;
        this.raf = 0;
        this.last = 0;
        this.slowDown = this.cpuBase;
        this.steps = Infinity;
        this.camera = { cx: 0, cy: 0, scale: 1 };
        this.fitScale = 1;
        this.width = 0;
        this.height = 0;
        this.dpr = 1;
        this.moved = false;
        this.pinching = null;
        this.applyPositions();
        this.resize();
        this.fit(0);
        this.bind();
        this.draw();
    }

    applyPositions() {
        const m = this.cpu.matrices.nodes;
        for (const node of this.state.data.nodes) {
            const offset = this.cpu.offset.get(this.state.model.keyOf(node.id));
            if (offset === undefined) continue;
            node.x = m[offset];
            node.y = m[offset + 1];
        }
    }

    resize() {
        const rect = this.container.getBoundingClientRect();
        this.width = Math.max(1, Math.round(rect.width));
        this.height = Math.max(1, Math.round(rect.height));
        this.dpr = Math.min(2, window.devicePixelRatio || 1);
        this.canvas.width = Math.round(this.width * this.dpr);
        this.canvas.height = Math.round(this.height * this.dpr);
        this.canvas.style.width = this.width + 'px';
        this.canvas.style.height = this.height + 'px';
    }

    bounds() {
        return this.cpu.bounds();
    }

    reframe() {
        const { nodes } = this.state.data;
        this.original ??= nodes.map(node => ({ x: node.x, y: node.y, size: node.sizePx }));
        const points = spread(this.original, this.width, this.height);
        nodes.forEach((node, i) => this.cpu.setPosition(this.state.model.keyOf(node.id), points[i]));
        this.applyPositions();
        this.fit();
    }

    fit() {
        this.camera = this.fitTarget();
        this.fitScale = this.camera.scale;
        this.draw();
    }

    follow() {
        const target = this.fitTarget();
        const part = 0.22;
        const c = this.camera;
        c.cx += (target.cx - c.cx) * part;
        c.cy += (target.cy - c.cy) * part;
        c.scale *= Math.pow(target.scale / c.scale, part);
        this.fitScale = c.scale;
    }

    fitTarget() {
        const box = this.cpu.bounds();
        const cx = (box.x[0] + box.x[1]) / 2;
        const cy = (box.y[0] + box.y[1]) / 2;
        const spanX = Math.max(1e-6, box.x[1] - box.x[0]);
        const spanY = Math.max(1e-6, box.y[1] - box.y[0]);
        const pad = 28;
        const scale = Math.min((this.width - pad * 2) / spanX, (this.height - pad * 2) / spanY) || 1;
        return { cx, cy, scale };
    }

    clampScale(scale) {
        return Math.max(this.fitScale / 40, Math.min(this.fitScale * 12, scale));
    }

    toScreen(node) {
        return {
            x: this.width / 2 + (node.x - this.camera.cx) * this.camera.scale,
            y: this.height / 2 - (node.y - this.camera.cy) * this.camera.scale
        };
    }

    zoomAt(px, py, factor) {
        const c = this.camera;
        const next = this.clampScale(c.scale * factor);
        if (next === c.scale) return;
        const wx = c.cx + (px - this.width / 2) / c.scale;
        const wy = c.cy - (py - this.height / 2) / c.scale;
        c.scale = next;
        c.cx = wx - (px - this.width / 2) / next;
        c.cy = wy + (py - this.height / 2) / next;
        this.draw();
    }

    centerOn(key, lift) {
        const node = this.state.model.byKey.get(key);
        if (!node) return;
        const c = this.camera;
        c.scale = this.clampScale(Math.max(c.scale, this.fitScale * 3));
        c.cx = node.x;
        c.cy = node.y - lift / c.scale;
        this.draw();
    }

    radius(node) {
        const zoom = Math.sqrt(this.camera.scale / this.fitScale);
        if (this.state.readable) {
            const spacing = Math.sqrt((this.width - 56) * (this.height - 56) / this.state.data.nodes.length);
            return node.sizePx * Math.min(0.76, spacing / 48) * zoom;
        }
        return Math.max(2, Math.min(18, (2 + node.sizePx * 0.42) * zoom));
    }

    hit(px, py) {
        let best = null;
        let bestDist = Infinity;
        for (const node of this.state.data.nodes) {
            const p = this.state.palette.nodes.get(this.state.model.keyOf(node.id));
            if (p.hidden) continue;
            const s = this.toScreen(node);
            const r = this.radius(node) + 6;
            const dx = s.x - px;
            const dy = s.y - py;
            const d = dx * dx + dy * dy;
            if (d <= r * r && d < bestDist) {
                best = node;
                bestDist = d;
            }
        }
        return best ? this.state.model.keyOf(best.id) : null;
    }

    draw() {
        if (!this.ctx) return;
        const ctx = this.ctx;
        const { theme, nodes: paletteNodes, edges: paletteEdges } = this.state.palette;
        const focus = this.state.focus;
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        ctx.clearRect(0, 0, this.width, this.height);
        ctx.fillStyle = theme.surface;
        ctx.fillRect(0, 0, this.width, this.height);

        const positions = new Map();
        for (const node of this.state.data.nodes) {
            const key = this.state.model.keyOf(node.id);
            positions.set(key, this.toScreen(node));
        }

        ctx.lineCap = 'round';
        const zoom = Math.sqrt(this.camera.scale / this.fitScale);
        for (const edge of this.state.model.edges) {
            const pe = paletteEdges.get(edge.key);
            if (pe.hidden) continue;
            const a = positions.get(edge.sourceKey);
            const b = positions.get(edge.targetKey);
            const lit = focus ? focus.edges.has(edge.key) : false;
            ctx.strokeStyle = pe.color;
            ctx.globalAlpha = focus && !lit ? 0.18 : 0.75;
            ctx.lineWidth = Math.max(0.8, edgeSize(edge.weight) * Math.min(1.6, zoom)) + (lit ? 0.8 : 0);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            if (edge.sourceKey === edge.targetKey) {
                ctx.arc(a.x + 8, a.y - 8, 6, 0, Math.PI * 2);
            } else {
                ctx.lineTo(b.x, b.y);
            }
            ctx.stroke();
            if (edge.directed && edge.sourceKey !== edge.targetKey) {
                const angle = Math.atan2(b.y - a.y, b.x - a.x);
                const size = Math.min(14, 5 + zoom * 2.5);
                const r = this.radius(this.state.model.byKey.get(edge.targetKey));
                const tipX = b.x - Math.cos(angle) * (r - 1);
                const tipY = b.y - Math.sin(angle) * (r - 1);
                ctx.beginPath();
                ctx.moveTo(tipX, tipY);
                ctx.lineTo(tipX - Math.cos(angle - 0.42) * size, tipY - Math.sin(angle - 0.42) * size);
                ctx.lineTo(tipX - Math.cos(angle + 0.42) * size, tipY - Math.sin(angle + 0.42) * size);
                ctx.closePath();
                ctx.fillStyle = pe.color;
                ctx.fill();
            }
        }
        ctx.globalAlpha = 1;

        const order = this.state.data.nodes;
        for (const node of order) {
            const key = this.state.model.keyOf(node.id);
            const pn = paletteNodes.get(key);
            if (pn.hidden) continue;
            const s = positions.get(key);
            const r = this.radius(node);
            const dim = focus && !focus.nodes.has(key);
            ctx.globalAlpha = dim ? 0.3 : 1;
            ctx.fillStyle = pn.color;
            ctx.beginPath();
            ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
            ctx.fill();
            if (focus && key === focus.active) {
                ctx.strokeStyle = theme.ink;
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.arc(s.x, s.y, r + 3, 0, Math.PI * 2);
                ctx.stroke();
            }
        }
        ctx.globalAlpha = 1;

        if (this.state.readable) {
            if (!this.running) {
                for (const [key, p] of positions) p.radius = this.radius(this.state.model.byKey.get(key));
                drawLabels(ctx, this.state, positions, this.width, this.height, zoom ** 2);
            }
            return;
        }
        const cell = 100;
        const grid = new Map();
        const candidates = focus ? order.filter(node => focus.nodes.has(this.state.model.keyOf(node.id))) : order;
        for (const node of candidates) {
            const key = this.state.model.keyOf(node.id);
            if (paletteNodes.get(key).hidden) continue;
            const s = positions.get(key);
            if (s.x < -80 || s.y < -30 || s.x > this.width + 80 || s.y > this.height + 30) continue;
            const id = Math.floor(s.x / cell) + ':' + Math.floor(s.y / cell);
            const current = grid.get(id);
            if (!current || node.degree > current.node.degree) grid.set(id, { node, s });
        }
        if (focus) {
            for (const key of focus.nodes) {
                const node = this.state.model.byKey.get(key);
                if (node && !paletteNodes.get(key).hidden) grid.set('f' + key, { node, s: positions.get(key) });
            }
        }
        ctx.font = '13px system-ui, sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = theme.ink;
        for (const { node, s } of grid.values()) {
            const r = this.radius(node);
            const text = node.label.length > 32 ? node.label.slice(0, 31) + '…' : node.label;
            ctx.fillStyle = theme.surface;
            ctx.globalAlpha = 0.8;
            const w = ctx.measureText(text).width;
            ctx.fillRect(s.x + r + 3, s.y - 8, w + 4, 16);
            ctx.globalAlpha = 1;
            ctx.fillStyle = theme.ink;
            ctx.fillText(text, s.x + r + 5, s.y);
        }
    }

    bind() {
        const canvas = this.canvas;
        let down = null;
        let panning = false;
        canvas.addEventListener('pointerdown', event => {
            if (event.pointerType !== 'mouse' || event.button !== 0) return;
            down = { x: event.clientX, y: event.clientY, cx: this.camera.cx, cy: this.camera.cy };
            panning = false;
            canvas.setPointerCapture(event.pointerId);
        });
        canvas.addEventListener('pointermove', event => {
            if (event.pointerType !== 'mouse') return;
            if (down) {
                const dx = event.clientX - down.x;
                const dy = event.clientY - down.y;
                if (!panning && dx * dx + dy * dy > 25) panning = true;
                if (panning) {
                    this.state.userMoved = true;
                    this.camera.cx = down.cx - dx / this.camera.scale;
                    this.camera.cy = down.cy + dy / this.camera.scale;
                    this.moved = true;
                    this.draw();
                }
                return;
            }
            if (this.state.data.nodes.length > HOVER_LIMIT) return;
            const rect = canvas.getBoundingClientRect();
            const key = this.hit(event.clientX - rect.left, event.clientY - rect.top);
            if (key !== this.state.hovered) {
                this.state.hovered = key;
                this.state.applyFocus();
            }
        });
        const endPan = event => {
            if (event.pointerType !== 'mouse') return;
            down = null;
            if (panning) setTimeout(() => { this.moved = false; }, 0);
            panning = false;
        };
        canvas.addEventListener('pointerup', endPan);
        canvas.addEventListener('pointercancel', endPan);
        canvas.addEventListener('pointerleave', event => {
            if (event.pointerType !== 'mouse' || down) return;
            if (this.state.hovered !== null) {
                this.state.hovered = null;
                this.state.applyFocus();
            }
        });
        canvas.addEventListener('click', event => {
            if (this.moved) return;
            const rect = canvas.getBoundingClientRect();
            const key = this.hit(event.clientX - rect.left, event.clientY - rect.top);
            this.state.selected = key;
            this.state.hovered = null;
            this.state.applyFocus();
        });
        canvas.addEventListener('wheel', event => {
            if (!event.ctrlKey && !event.metaKey) return;
            this.state.userMoved = true;
            event.preventDefault();
            const rect = canvas.getBoundingClientRect();
            const factor = Math.pow(1.0015, -event.deltaY);
            this.zoomAt(event.clientX - rect.left, event.clientY - rect.top, factor);
        }, { passive: false });
        canvas.addEventListener('touchstart', event => {
            if (event.touches.length !== 2) return;
            this.state.userMoved = true;
            event.preventDefault();
            const rect = canvas.getBoundingClientRect();
            const [a, b] = event.touches;
            this.pinching = {
                dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
                mx: (a.clientX + b.clientX) / 2 - rect.left,
                my: (a.clientY + b.clientY) / 2 - rect.top
            };
        }, { passive: false });
        canvas.addEventListener('touchmove', event => {
            if (event.touches.length !== 2 || !this.pinching) return;
            event.preventDefault();
            const rect = canvas.getBoundingClientRect();
            const [a, b] = event.touches;
            const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
            const mx = (a.clientX + b.clientX) / 2 - rect.left;
            const my = (a.clientY + b.clientY) / 2 - rect.top;
            const before = this.pinching;
            const factor = dist / Math.max(1, before.dist);
            const c = this.camera;
            const wx = c.cx + (before.mx - this.width / 2) / c.scale;
            const wy = c.cy - (before.my - this.height / 2) / c.scale;
            c.scale = this.clampScale(c.scale * factor);
            c.cx = wx - (mx - this.width / 2) / c.scale;
            c.cy = wy + (my - this.height / 2) / c.scale;
            this.pinching = { dist, mx, my };
            this.draw();
        }, { passive: false });
        const endPinch = event => {
            if (event.touches.length < 2) this.pinching = null;
        };
        canvas.addEventListener('touchend', endPinch);
        canvas.addEventListener('touchcancel', endPinch);
    }

    applyPalette() { this.draw(); }
    applyFocus() { this.draw(); }
    refreshAll() { this.draw(); }
    broken() { return false; }
    setGestureTarget() {}
    pace(k) { Object.assign(this, paceAt(k)); }

    startLive() {
        if (this.running) return;
        this.running = true;
        const frame = () => {
            this.raf = 0;
            if (!this.running) return;
            const start = performance.now();
            runSteps(this.cpu, this.slowDown, this.steps, start - this.last);
            this.last = start;
            this.applyPositions();
            this.draw();
            this.raf = requestAnimationFrame(frame);
        };
        this.raf = requestAnimationFrame(frame);
    }

    pauseLive() {
        this.running = false;
        if (this.raf) cancelAnimationFrame(this.raf);
        this.raf = 0;
    }

    resumeLive() {
        this.startLive();
    }

    stopLive() {
        this.pauseLive();
    }

    async settleHeadless(fits) {
        const start = performance.now();
        while (performance.now() - start < 1500) {
            this.cpu.step(1, this.cpuBase);
        }
        this.applyPositions();
        if (fits) this.state.fitLayout(0);
        this.draw();
    }

    destroy() {
        this.pauseLive();
        this.canvas.remove();
    }
}

function buildDom() {
    const app = document.getElementById('app');
    app.replaceChildren();
    const bar = el('div', { class: 'bar', role: 'toolbar' });
    const search = el('input', { type: 'search', id: 'search', class: 'search', placeholder: 'Find a node', 'aria-label': 'Find a node', 'aria-controls': 'results', 'aria-autocomplete': 'list', autocomplete: 'off', spellcheck: 'false' });
    const results = el('ul', { id: 'results', class: 'results', role: 'listbox', hidden: '' });
    const searchWrap = el('div', { class: 'search-wrap' }, [search, results]);
    const btn = (id, label, iconName, extra = {}) => {
        const b = el('button', { id, type: 'button', class: 'icon-btn', 'aria-label': label, title: label, ...extra }, [icon(iconName)]);
        return b;
    };
    const fit = btn('fit', 'Fit to view', 'fit');
    const play = btn('play', 'Play layout again', 'play');
    const stop = btn('stop', 'Stop layout', 'stop');
    const move = btn('move', 'Move graph with one finger', 'move', { 'aria-pressed': 'false' });
    const groups = btn('groups', 'Groups', 'groups', { 'aria-expanded': 'false', 'aria-controls': 'legend' });
    const full = btn('full', 'Full screen', 'full');
    bar.append(searchWrap, el('div', { class: 'bar-buttons' }, [fit, play, stop, move, groups, full]));
    const legend = el('div', { id: 'legend', class: 'legend', hidden: '' });
    const stage = el('div', { id: 'stage', class: 'stage' });
    const graph = el('div', { id: 'graph', class: 'graph' });
    const details = el('aside', { id: 'details', class: 'details', 'aria-live': 'polite', hidden: '' });
    const overlay = el('div', { id: 'overlay', class: 'overlay', hidden: '' });
    stage.append(graph, details, overlay);
    app.append(bar, legend, stage);
    return { app, bar, search, results, fit, play, stop, move, groups, full, legend, stage, graph, details, overlay };
}

function start(text) {
    const { app, bar, search, results, fit: fitBtn, play: playBtn, stop: stopBtn, move: moveBtn, groups: groupsBtn, full: fullBtn, legend, stage, graph: holder, details, overlay } = buildDom();
    const state = {
        data: null,
        model: null,
        backend: null,
        scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
        palette: null,
        hidden: new Set(),
        selected: null,
        hovered: null,
        focus: null,
        dragging: false,
        userMoved: false,
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        visible: false,
        ready: false,
        settledMs: null,
        losses: 0,
        rebuildTimer: 0
    };

    try {
        state.data = graphData(text, LIMITS);
    } catch (error) {
        send({ type: 'fail', reason: error instanceof GraphError ? 'input' : 'error' });
        return;
    }
    state.model = createModel(state.data);
    state.readable = state.data.nodes.length <= READABLE_NODES;
    state.fitLayout = duration => {
        if (state.readable) state.backend.reframe(duration);
        else state.backend.fit(duration);
    };
    startPositions(state.data);

    const applyTheme = () => {
        const theme = THEME[state.scheme];
        for (const [name, value] of Object.entries(theme)) app.style.setProperty('--' + name, value);
        app.dataset.scheme = state.scheme;
    };
    const rebuildPalette = () => {
        state.palette = paletteFor(state.data, state.model, state.scheme, state.hidden);
    };
    state.applyPalette = () => {
        rebuildPalette();
        state.backend?.applyPalette();
        updateLegend();
    };
    state.applyFocus = () => {
        const key = state.hovered ?? state.selected;
        state.focus = key === null ? null : focusFor(state.model, key);
        state.backend?.applyFocus();
        updateDetails(key);
        markSelection(key);
    };

    /* ---- details card ---- */
    const detailsTitle = el('h2', { class: 'details-title' });
    const detailsBody = el('div', { class: 'details-body' });
    const detailsClose = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close details', onclick: () => {
        state.selected = null;
        state.hovered = null;
        state.applyFocus();
    } }, [icon('close')]);
    details.append(el('div', { class: 'details-head' }, [detailsTitle, detailsClose]), detailsBody);

    function updateDetails(key) {
        detailsBody.replaceChildren();
        if (!key) {
            details.hidden = true;
            return;
        }
        const node = state.model.byKey.get(key);
        if (!node) {
            details.hidden = true;
            return;
        }
        details.hidden = false;
        detailsTitle.textContent = node.label;
        const rows = [];
        rows.push(['Group', node.group ?? '—']);
        rows.push(['Links', String(node.degree)]);
        for (const entry of node.details) rows.push([entry.name, entry.value]);
        const dl = el('dl', { class: 'details-list' });
        for (const [name, value] of rows) {
            dl.append(el('dt', { text: name }), el('dd', { text: value }));
        }
        detailsBody.append(dl);
        const incident = state.model.incident.get(key) || [];
        const labels = incident.filter(edge => edge.label).slice(0, 10);
        if (labels.length) {
            const list = el('ul', { class: 'details-edges' });
            for (const edge of labels) {
                const otherKey = edge.sourceKey === key ? edge.targetKey : edge.sourceKey;
                const other = state.model.byKey.get(otherKey);
                list.append(el('li', { text: edge.label + (other ? ' → ' + other.label : '') }));
            }
            detailsBody.append(list);
        }
        if (node.link) {
            detailsBody.append(el('button', {
                class: 'link-btn', type: 'button', title: node.link,
                onclick: () => send({ type: 'open', href: node.link })
            }, [el('span', { text: node.link })]));
        }
    }

    function markSelection(key) {
        for (const item of results.querySelectorAll('[data-key]')) {
            item.setAttribute('aria-selected', item.dataset.key === key ? 'true' : 'false');
        }
    }

    /* ---- legend ---- */
    function updateLegend() {
        legend.replaceChildren();
        if (!state.data.groups.length) {
            legend.hidden = true;
            return;
        }
        const list = el('ul', { class: 'legend-list' });
        const colors = state.scheme === 'dark' ? PALETTE.dark : PALETTE.light;
        state.data.groups.forEach((group, index) => {
            const shown = !state.hidden.has(index);
            const color = group.key === null ? OTHER[state.scheme] : index < colors.length ? colors[index] : OTHER[state.scheme];
            const swatch = el('span', { class: 'legend-swatch' });
            swatch.style.background = color;
            const button = el('button', {
                type: 'button', class: 'legend-item', 'aria-pressed': shown ? 'true' : 'false',
                onclick: () => {
                    if (state.hidden.has(index)) state.hidden.delete(index);
                    else state.hidden.add(index);
                    state.applyPalette();
                }
            }, [swatch, el('span', { class: 'legend-name', text: group.name }), el('span', { class: 'legend-count', text: String(group.count) })]);
            list.append(el('li', {}, [button]));
        });
        legend.append(list);
        legend.hidden = !legend.dataset.open || legend.dataset.open === 'false';
    }
    legend.dataset.open = 'false';
    groupsBtn.addEventListener('click', () => {
        const open = legend.dataset.open !== 'true';
        legend.dataset.open = open ? 'true' : 'false';
        groupsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        legend.hidden = !open || !state.data.groups.length;
    });

    /* ---- search ---- */
    let matches = [];
    const runSearch = () => {
        const query = search.value.trim().toLowerCase();
        results.replaceChildren();
        results.hidden = true;
        matches = [];
        if (!query) return;
        const scored = [];
        for (const node of state.data.nodes) {
            const label = node.label.toLowerCase();
            const id = node.id.toLowerCase();
            let score = -1;
            if (label.startsWith(query)) score = 0;
            else if (label.includes(query)) score = 1;
            else if (id.startsWith(query)) score = 2;
            else if (id.includes(query)) score = 3;
            if (score < 0) continue;
            scored.push({ node, score });
            if (scored.length > 400) break;
        }
        scored.sort((a, b) => a.score - b.score || b.node.degree - a.node.degree);
        matches = scored.slice(0, 20).map(item => item.node);
        if (!matches.length) {
            results.append(el('li', { class: 'search-empty', text: 'No match' }));
            results.hidden = false;
            return;
        }
        matches.forEach((node, index) => {
            const item = el('li', { role: 'option', 'aria-selected': 'false', 'data-key': state.model.keyOf(node.id) }, [
                el('button', { type: 'button', onclick: () => choose(node) }, [el('span', { text: node.label }), el('span', { class: 'search-id', text: node.id === node.label ? '' : node.id })])
            ]);
            item.id = 'search-result-' + index;
            results.append(item);
        });
        results.hidden = false;
    };
    const choose = node => {
        const key = state.model.keyOf(node.id);
        if (node.bucket >= 0 && state.hidden.has(node.bucket)) {
            state.hidden.delete(node.bucket);
            state.applyPalette();
        }
        state.selected = key;
        state.hovered = null;
        state.applyFocus();
        state.backend?.centerOn(key, stage.clientWidth < 600 ? details.offsetHeight / 2 : 0);
        results.hidden = true;
        search.value = node.label;
        search.setAttribute('aria-activedescendant', '');
    };
    const bigGraph = state.data.nodes.length > 20000;
    if (!bigGraph) search.addEventListener('input', runSearch);
    search.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            if (bigGraph) runSearch();
            if (matches.length) choose(matches[0]);
        } else if (event.key === 'Escape') {
            results.hidden = true;
        }
    });
    search.addEventListener('blur', () => { setTimeout(() => { results.hidden = true; }, 150); });

    /* ---- settle control ---- */
    const settle = { active: false, elapsed: 0, last: 0, timer: 0, fits: true, gap: 100 };
    const stopTimer = () => { if (settle.timer) clearTimeout(settle.timer); settle.timer = 0; };
    const finishSettle = (extra = 0) => {
        stopTimer();
        const ms = Math.round(settle.elapsed + extra);
        state.backend.stopLive();
        settle.active = false;
        if (!state.userMoved && settle.fits) state.fitLayout(250);
        else state.backend.refreshAll();
        state.settledMs = ms;
        send({ type: 'settled', ms });
    };
    const tick = () => {
        settle.timer = 0;
        if (!settle.active) return;
        const now = performance.now();
        const gap = now - settle.last;
        if (state.visible && !document.hidden) {
            settle.elapsed += gap;
            settle.gap = Math.max(100, settle.gap * 0.6 + gap * 0.4);
        }
        settle.last = now;
        if (state.backend.broken()) {
            useCpu();
            return;
        }
        const k = Math.min(1, settle.elapsed / SETTLE_MS);
        state.backend.pace(k);
        if (settle.fits && !state.userMoved) state.backend.follow(Math.min(400, settle.gap));
        if (k >= 1) {
            finishSettle();
            return;
        }
        if (settle.elapsed >= 2500 && settle.elapsed + settle.gap >= SETTLE_MS) {
            finishSettle(settle.gap);
            return;
        }
        if (state.visible && !document.hidden) settle.timer = setTimeout(tick, 100);
    };
    const beginSettle = ({ fits = true } = {}) => {
        stopTimer();
        settle.active = true;
        settle.elapsed = 0;
        settle.last = performance.now();
        settle.gap = 100;
        settle.fits = fits;
        state.userMoved = false;
        if (state.reducedMotion) {
            settle.active = false;
            state.backend.pauseLive();
            state.backend.settleHeadless(fits).then(() => {
                state.settledMs = 0;
                send({ type: 'settled', ms: 0 });
            });
            return;
        }
        state.backend.startLive();
        if (state.visible && !document.hidden) {
            settle.timer = setTimeout(tick, 100);
        } else {
            state.backend.pauseLive();
        }
    };
    const sleep = () => {
        if (!settle.active) return;
        stopTimer();
        state.backend.pauseLive();
    };
    const wake = () => {
        if (!state.ready || !state.visible || document.hidden || state.reducedMotion) return;
        if (settle.active) {
            settle.last = performance.now();
            state.backend.resumeLive();
            if (!settle.timer) settle.timer = setTimeout(tick, 100);
        } else if (state.settledMs === null) {
            beginSettle({ fits: true });
        }
    };
    document.addEventListener('visibilitychange', () => (document.hidden ? sleep() : wake()));
    state.resumeAfterDrag = () => beginSettle({ fits: false });

    const play = () => {
        if (!state.ready) return;
        stopTimer();
        settle.active = false;
        state.backend?.destroy();
        state.backend = null;
        restartBackend();
    };
    const useCpu = () => {
        mode = 'cpu';
        settle.active = false;
        state.backend.destroy();
        state.backend = null;
        restartBackend();
        send({ type: 'ready', mode: state.backend.mode });
    };
    const stop = () => {
        if (!settle.active) return;
        finishSettle();
    };

    let mode = null;
    const restartBackend = () => {
        startPositions(state.data);
        rebuildPalette();
        createBackend();
        state.applyFocus();
        updateLegend();
        beginSettle({ fits: true });
    };

    const createBackend = () => {
        holder.replaceChildren();
        const nodes = state.data.nodes.length;
        const edges = state.model.edges.length;
        if (mode === 'gpu' || mode === 'cpu') {
            try {
                state.backend = new SigmaBackend(mode, holder, state);
                state.backend.setGestureTarget(moveMode ? 'graph' : 'shared');
                return;
            } catch (error) {
                state.backend = null;
                holder.replaceChildren();
                if (!webglReady) throw error;
                mode = null;
            }
        }
        if (nodes <= CANVAS_MAX_NODES && edges <= CANVAS_MAX_EDGES) {
            mode = 'canvas';
            state.backend = new CanvasBackend(holder, state);
            return;
        }
        throw new Error('no backend');
    };

    let webglReady = null;
    const probe = () => {
        let gl = null;
        try {
            const canvas = document.createElement('canvas');
            gl = canvas.getContext('webgl2');
        } catch {
            gl = null;
        }
        if (!gl) return { webgl2: false, float: false, blend: false };
        const float = !!gl.getExtension('EXT_color_buffer_float');
        const blend = !!gl.getExtension('EXT_float_blend');
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return { webgl2: true, float, blend };
    };

    const init = async () => {
        applyTheme();
        rebuildPalette();
        const caps = probe();
        webglReady = caps.webgl2 && caps.float;
        mode = caps.webgl2 && caps.float ? (caps.blend ? 'gpu' : 'cpu') : null;
        const nodes = state.data.nodes.length;
        const edges = state.model.edges.length;
        try {
            if (mode) createBackend();
            else if (nodes <= CANVAS_MAX_NODES && edges <= CANVAS_MAX_EDGES) createBackend();
            else {
                send({ type: 'fail', reason: caps.webgl2 ? 'float' : 'webgl2' });
                return;
            }
        } catch (error) {
            mode = null;
            try {
                if (nodes <= CANVAS_MAX_NODES && edges <= CANVAS_MAX_EDGES) createBackend();
                else throw error;
            } catch {
                send({ type: 'fail', reason: caps.webgl2 && caps.float ? 'error' : caps.webgl2 ? 'float' : 'webgl2' });
                return;
            }
        }
        await open();
    };
    const open = async () => {
        const backend = state.backend;
        await new Promise(resolve => requestAnimationFrame(() => resolve()));
        if (state.backend !== backend) return;
        backend.resize();
        backend.fit(0);
        if (state.reducedMotion) {
            await backend.settleHeadless(true);
        }
        if (state.backend === backend && backend.broken()) {
            mode = 'cpu';
            backend.destroy();
            state.backend = null;
            startPositions(state.data);
            createBackend();
            return open();
        }
        if (state.backend !== backend) return;
        overlay.hidden = true;
        state.ready = true;
        state.applyFocus();
        updateLegend();
        send({ type: 'ready', mode: backend.mode });
        if (state.reducedMotion) {
            state.settledMs = 0;
            send({ type: 'settled', ms: 0 });
        } else if (state.visible) {
            beginSettle({ fits: true });
        }
    };

    /* ---- toolbar buttons ---- */
    fitBtn.addEventListener('click', () => {
        state.userMoved = false;
        if (state.ready && !settle.active && state.readable && !state.backend.original) state.fitLayout(250);
        else state.backend?.fit(250);
    });
    playBtn.addEventListener('click', play);
    stopBtn.addEventListener('click', stop);
    let moveMode = false;
    let moveBefore = false;
    const setMove = on => {
        moveMode = on;
        moveBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
        state.backend?.setGestureTarget(on ? 'graph' : 'shared');
    };
    moveBtn.addEventListener('click', () => setMove(!moveMode));
    fullBtn.addEventListener('click', () => {
        send({ type: 'fullscreen', on: app.dataset.fullscreen !== 'true' });
    });
    state.setFullscreen = on => {
        if (on === (app.dataset.fullscreen === 'true')) return;
        app.dataset.fullscreen = on ? 'true' : 'false';
        if (on) moveBefore = moveMode;
        setMove(on || moveBefore);
        requestAnimationFrame(() => {
            state.backend?.resize();
            state.backend?.refreshAll();
        });
    };
    window.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            if (results.hidden === false) {
                results.hidden = true;
            } else if (state.selected !== null || state.hovered !== null) {
                state.selected = null;
                state.hovered = null;
                state.applyFocus();
            } else if (app.dataset.fullscreen === 'true') {
                send({ type: 'fullscreen', on: false });
            }
        }
    });

    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', event => {
        state.scheme = event.matches ? 'dark' : 'light';
        applyTheme();
        state.applyPalette();
        state.backend?.applyFocus();
    });

    const observer = new ResizeObserver(() => {
        state.backend?.resize();
        if (state.ready && state.readable && !settle.active && !state.dragging) state.fitLayout(0);
        else if (state.backend?.mode === 'canvas') state.backend.draw();
    });
    observer.observe(stage);

    const reopen = () => {
        if (document.hidden) {
            document.addEventListener('visibilitychange', reopen, { once: true });
            return;
        }
        if (state.losses > MAX_CONTEXT_LOSSES) {
            webglReady = false;
            mode = null;
        }
        try {
            createBackend();
        } catch {
            send({ type: 'fail', reason: 'error' });
            return;
        }
        open().catch(() => {
            if (state.backend) send({ type: 'fail', reason: 'error' });
        });
    };
    state.contextLost = () => {
        stopTimer();
        settle.active = false;
        state.losses++;
        state.dragging = false;
        state.ready = false;
        state.settledMs = null;
        state.backend?.destroy();
        state.backend = null;
        overlay.hidden = false;
        overlay.textContent = 'Drawing paused';
        clearTimeout(state.rebuildTimer);
        state.rebuildTimer = setTimeout(reopen, 300);
    };

    init().catch(() => {
        if (state.backend) send({ type: 'fail', reason: 'error' });
    });

    portHandler = message => {
        if (!message || typeof message !== 'object') return;
        if (message.type === 'visible' && typeof message.on === 'boolean') {
            const was = state.visible;
            state.visible = message.on;
            if (!state.ready) return;
            if (message.on && !was) wake();
            else if (!message.on && was) sleep();
        } else if (message.type === 'fullscreen' && typeof message.on === 'boolean') {
            state.setFullscreen(message.on);
        }
    };
}

let portHandler = null;

function send(message) {
    if (sendPort) sendPort.postMessage(message);
}

let sendPort = null;

window.addEventListener('message', event => {
    if (event.source !== parent || window.origin !== 'null' || !event.ports.length) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.type !== 'init' || typeof data.text !== 'string') return;
    sendPort = event.ports[0];
    sendPort.onmessage = message => portHandler?.(message.data);
    try {
        start(data.text);
    } catch {
        send({ type: 'fail', reason: 'error' });
    }
}, { once: true });

const FRAME_STYLE = `
:root { color-scheme: light dark; }
html, body { margin: 0; height: 100%; overflow: hidden; background: #fff; }
#app {
    --surface: #ffffff; --ink: #14181a; --quiet: #536064; --line: #cdd4d5; --ground: #e9ecec; --fill: #dde2e2; --accent: #0b5cad;
    position: relative; height: 100%; display: flex; flex-direction: column; overflow: hidden;
    background: var(--surface); color: var(--ink);
    font: 14px/1.35 system-ui, -apple-system, 'Segoe UI', sans-serif;
}
#app button, #app input { font: inherit; color: inherit; }
#app [hidden] { display: none !important; }
.bar {
    display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
    padding: 8px; border-bottom: 1px solid var(--line); background: var(--surface); flex: none;
}
.search-wrap { position: relative; flex: 1 1 10rem; min-width: 0; max-width: 22rem; }
.search {
    width: 100%; box-sizing: border-box; min-height: 40px; padding: 6px 10px;
    border: 1px solid var(--line); border-radius: 6px; background: var(--ground);
}
.search:focus-visible, .icon-btn:focus-visible, .link-btn:focus-visible, .legend-item:focus-visible, .results button:focus-visible {
    outline: 2px solid var(--accent); outline-offset: 1px;
}
.results {
    position: absolute; z-index: 5; top: calc(100% + 4px); left: 0; right: 0; margin: 0; padding: 4px; list-style: none;
    max-height: 15rem; overflow: auto; background: var(--surface); border: 1px solid var(--line); border-radius: 6px;
    box-shadow: 0 6px 18px rgba(0, 0, 0, .18);
}
.results button {
    display: flex; justify-content: space-between; gap: 8px; width: 100%; min-height: 40px; padding: 6px 8px;
    border: 0; border-radius: 4px; background: none; text-align: left; cursor: pointer;
}
.results button:hover, .results [aria-selected="true"] button { background: var(--fill); }
.results .search-id { color: var(--quiet); font-size: 12px; overflow: hidden; text-overflow: ellipsis; }
.results .search-empty { padding: 8px; color: var(--quiet); }
.bar-buttons { display: flex; flex-wrap: wrap; gap: 4px; margin-left: auto; }
.icon-btn {
    display: inline-flex; align-items: center; justify-content: center;
    width: 40px; height: 40px; padding: 0; border: 1px solid transparent; border-radius: 6px;
    background: none; cursor: pointer; flex: none;
}
.icon-btn:hover { background: var(--fill); }
.icon-btn[aria-pressed="true"], .icon-btn[aria-expanded="true"] { background: var(--fill); border-color: var(--line); }
.legend { padding: 8px; border-bottom: 1px solid var(--line); background: var(--surface); flex: none; max-height: 30%; overflow: auto; }
.legend-list { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
.legend-item {
    display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 4px 10px;
    border: 1px solid var(--line); border-radius: 999px; background: none; cursor: pointer;
}
.legend-item[aria-pressed="false"] { color: var(--quiet); }
.legend-item[aria-pressed="false"] .legend-swatch { opacity: .25; }
.legend-item[aria-pressed="false"] .legend-name { text-decoration: line-through; }
.legend-swatch { width: 12px; height: 12px; border-radius: 50%; flex: none; }
.legend-count { color: var(--quiet); font-size: 12px; }
.stage { position: relative; flex: 1 1 auto; min-height: 0; }
.graph { position: absolute; inset: 0; background: var(--surface); }
.graph canvas { display: block; touch-action: pan-x pan-y; }
.graph .labels { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.rich-graph-canvas { touch-action: pan-x pan-y; }
.overlay {
    position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
    background: color-mix(in srgb, var(--surface) 82%, transparent); color: var(--ink); pointer-events: none;
}
.details {
    position: absolute; top: 8px; right: 8px; max-height: calc(100% - 16px); width: min(20rem, calc(100% - 16px)); overflow: auto;
    padding: 12px; box-sizing: border-box; background: var(--surface); border: 1px solid var(--line); border-radius: 8px;
    box-shadow: 0 6px 18px rgba(0, 0, 0, .18);
}
.details-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: -6px -8px 4px 0; }
.details-body > :last-child { margin-bottom: 0; }
.details-title { margin: 0; font-size: 16px; line-height: 1.3; overflow-wrap: anywhere; }
.details-list { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 0 0 10px; }
.details-list dt { color: var(--quiet); }
.details-list dd { margin: 0; overflow-wrap: anywhere; }
.details-edges { margin: 0 0 10px; padding-left: 18px; }
.details-edges li { overflow-wrap: anywhere; }
.link-btn {
    display: block; width: 100%; min-height: 40px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 6px;
    background: var(--ground); cursor: pointer; text-align: left; overflow-wrap: anywhere; color: var(--accent);
}
@media (max-width: 599px) {
    .details {
        top: auto; left: 8px; right: 8px; bottom: 8px; width: auto; max-height: 45%;
    }
    .search-wrap { max-width: none; }
    .bar-buttons { margin-left: 0; }
}
`;

if (!document.getElementById('frame-style')) {
    const style = document.createElement('style');
    style.id = 'frame-style';
    style.textContent = FRAME_STYLE;
    document.head.append(style);
}
