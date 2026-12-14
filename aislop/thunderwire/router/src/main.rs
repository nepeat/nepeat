//! twroute: finishes a board that is already placed and partly routed by hand.
//!
//! Input is a plain text dump of the board (see gen/rroute.py): nets with their rules, every piece
//! of existing copper with the connectivity cluster KiCad puts it in, holes, keep-outs, the board
//! outline and the filled plane polygons.  Output is a list of track segments and vias.
//!
//! Method: three signal layers on a square grid.  For each legality class (thin track, wide track,
//! via) there is a map that says which single net may put the centre of such a shape in a cell; a
//! cell inside the clearance halo of two nets is closed to everyone.  A* connects one open cluster
//! at a time to any other copper of its net (or, for plane nets, to a via into the plane).  When a
//! connection has no path, a second search may run through the halos of routed nets at a price that
//! grows with every conflict a cell has seen; the nets it runs over are ripped up and queued again.
//!
//! All cores: every round starts one differently seeded attempt per thread (order, via cost, layer
//! bias).  Later rounds start from the best result so far and reroute a random neighbourhood around
//! whatever is still open.  The best attempt wins; the same seed gives the same board.
//!
//! No unsafe, no dependencies.
#![forbid(unsafe_code)]

use std::cmp::Reverse;
use std::collections::{BinaryHeap, VecDeque};
use std::fmt::Write as _;
use std::time::Instant;

const NL: usize = 3; // signal layers
const NK: usize = 3; // legality classes: thin track, wide track, via
const BLOCK: u16 = 0xFFFF;
const NONE: u16 = 0xFFFE;
const NO_NET: usize = usize::MAX;
const DX: [i32; 8] = [1, 1, 0, -1, -1, -1, 0, 1];
const DY: [i32; 8] = [0, 1, 1, 1, 0, -1, -1, -1];
const THIN_MAX: f64 = 0.1111;

#[derive(Clone, Copy)]
struct Grid {
    g: f64,
    x0: f64,
    y0: f64,
    w: usize,
    h: usize,
}

impl Grid {
    fn n(&self) -> usize {
        self.w * self.h
    }
    fn xy(&self, idx: usize) -> (f64, f64) {
        (self.x0 + (idx % self.w) as f64 * self.g, self.y0 + (idx / self.w) as f64 * self.g)
    }
    fn near(&self, x: f64, y: f64) -> usize {
        let ix = ((x - self.x0) / self.g).round().clamp(0.0, (self.w - 1) as f64) as usize;
        let iy = ((y - self.y0) / self.g).round().clamp(0.0, (self.h - 1) as f64) as usize;
        iy * self.w + ix
    }
    /// Inclusive cell ranges that cover a box.
    fn span(&self, bb: (f64, f64, f64, f64)) -> Option<(usize, usize, usize, usize)> {
        let ax = ((bb.0 - self.x0) / self.g).ceil().max(0.0);
        let ay = ((bb.1 - self.y0) / self.g).ceil().max(0.0);
        let bx = ((bb.2 - self.x0) / self.g).floor().min((self.w - 1) as f64);
        let by = ((bb.3 - self.y0) / self.g).floor().min((self.h - 1) as f64);
        if bx < ax || by < ay {
            return None;
        }
        Some((ax as usize, ay as usize, bx as usize, by as usize))
    }
}

fn dseg(px: f64, py: f64, x1: f64, y1: f64, x2: f64, y2: f64) -> (f64, f64, f64) {
    let (dx, dy) = (x2 - x1, y2 - y1);
    let l2 = dx * dx + dy * dy;
    let t = if l2 == 0.0 { 0.0 } else { (((px - x1) * dx + (py - y1) * dy) / l2).clamp(0.0, 1.0) };
    let (qx, qy) = (x1 + t * dx, y1 + t * dy);
    (((px - qx).powi(2) + (py - qy).powi(2)).sqrt(), qx, qy)
}

#[derive(Clone)]
enum Shape {
    /// A box with rounded corners: also circles and ovals.
    RBox { cx: f64, cy: f64, hw: f64, hh: f64, r: f64 },
    /// A track: a segment with a radius.
    Seg { x1: f64, y1: f64, x2: f64, y2: f64, r: f64 },
}

impl Shape {
    /// Signed distance: negative inside.
    fn sd(&self, px: f64, py: f64) -> f64 {
        match *self {
            Shape::RBox { cx, cy, hw, hh, r } => {
                let qx = (px - cx).abs() - (hw - r);
                let qy = (py - cy).abs() - (hh - r);
                let (ox, oy) = (qx.max(0.0), qy.max(0.0));
                (ox * ox + oy * oy).sqrt() + qx.max(qy).min(0.0) - r
            }
            Shape::Seg { x1, y1, x2, y2, r } => dseg(px, py, x1, y1, x2, y2).0 - r,
        }
    }
    fn bbox(&self) -> (f64, f64, f64, f64) {
        match *self {
            Shape::RBox { cx, cy, hw, hh, .. } => (cx - hw, cy - hh, cx + hw, cy + hh),
            Shape::Seg { x1, y1, x2, y2, r } => (x1.min(x2) - r, y1.min(y2) - r, x1.max(x2) + r, y1.max(y2) + r),
        }
    }
    /// The exact point a track that reaches cell (px, py) is tied to.
    fn anchor(&self, px: f64, py: f64) -> (f64, f64) {
        match *self {
            Shape::RBox { cx, cy, .. } => (cx, cy),
            Shape::Seg { x1, y1, x2, y2, .. } => {
                let d = dseg(px, py, x1, y1, x2, y2);
                (d.1, d.2)
            }
        }
    }
    fn min_dim(&self) -> f64 {
        match *self {
            Shape::RBox { hw, hh, .. } => 2.0 * hw.min(hh),
            Shape::Seg { r, .. } => 2.0 * r,
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Pad,
    Track,
    Via,
}

struct Item {
    net: usize,
    cluster: usize,
    mask: u8,
    shape: Shape,
    kind: Kind,
    drill: f64,
}

struct Net {
    name: String,
    clr: f64,
    via_d: f64,
    via_drill: f64,
    route: bool,
    hs: bool,
    class_w: f64,
    /// Routed width and legality class; set once the open clusters are known.
    w: f64,
    k: usize,
    main: usize,
    planes: Vec<(usize, usize)>, // (cluster, plane map value)
    plane_map: Option<usize>,
}

struct Poly {
    mask: u8,
    tracks: bool,
    vias: bool,
    pts: Vec<(f64, f64)>,
}

struct Rules {
    edge: f64,
    hole: f64,
    h2h: f64,
    padweb: f64,
    hs_guard: f64,
    hs_via: f64,
    plane_margin: f64,
}

struct Task {
    net: usize,
    cluster: usize,
    est: f64,
    pos: (i32, i32),
}

struct Ctx {
    grid: Grid,
    nets: Vec<Net>,
    items: Vec<Item>,
    layers: Vec<String>,
    fixed: Vec<Vec<u16>>,     // [k * NL + l]
    core: Vec<Vec<u16>>,      // [l]: net + 1 where a track of that net sits wholly inside its own copper
    node0: Vec<Vec<u32>>,     // [l]: item + 1 on the cells a route may start from or end on
    vblock: Vec<u8>,          // no via here, whatever the net
    plane_maps: Vec<Vec<u8>>, // per plane net: island + 1 where a via lands in its plane
    item_cells: Vec<Vec<(u8, u32)>>,
    item_bbox: Vec<[i32; 4]>,
    net_items: Vec<Vec<usize>>,
    net_tasks: Vec<Vec<usize>>,
    net_clusters: Vec<Vec<usize>>,
    nclusters: usize,
    tasks: Vec<Task>,
    r2t: Vec<[f64; NK]>,
    r2v: Vec<[f64; NK]>,
    offs_t: Vec<Vec<Vec<(i32, i32)>>>,
    offs_v: Vec<Vec<Vec<(i32, i32)>>>,
    offs_hole: Vec<(i32, i32)>,
    offs_scan: Vec<(i32, i32, i32)>,
    rmax: i32,
}

/// What a radius has to grow by so that a check at cell centres also holds along the steps between them.
fn infl(r: f64, g: f64) -> f64 {
    (r * r + g * g).sqrt() + 0.002
}

fn disc(r2: f64) -> Vec<(i32, i32)> {
    let m = r2.sqrt().ceil() as i32;
    let mut v = Vec::new();
    for dy in -m..=m {
        for dx in -m..=m {
            if (dx * dx + dy * dy) as f64 <= r2 {
                v.push((dx, dy));
            }
        }
    }
    v
}

fn raster_parity(grid: &Grid, rings: &[Vec<(f64, f64)>]) -> Vec<u8> {
    let mut out = vec![0u8; grid.n()];
    let mut xs: Vec<f64> = Vec::new();
    for iy in 0..grid.h {
        let y = grid.y0 + iy as f64 * grid.g + 1e-7;
        xs.clear();
        for ring in rings {
            let n = ring.len();
            for i in 0..n {
                let (x1, y1) = ring[i];
                let (x2, y2) = ring[(i + 1) % n];
                if (y1 <= y) != (y2 <= y) {
                    xs.push(x1 + (y - y1) * (x2 - x1) / (y2 - y1));
                }
            }
        }
        xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        for pair in xs.chunks(2) {
            if pair.len() < 2 {
                break;
            }
            let a = ((pair[0] - grid.x0) / grid.g).ceil().max(0.0);
            let b = ((pair[1] - grid.x0) / grid.g).floor().min((grid.w - 1) as f64);
            if b < a {
                continue;
            }
            for ix in a as usize..=b as usize {
                out[iy * grid.w + ix] = 1;
            }
        }
    }
    out
}

fn ring_dist(rings: &[Vec<(f64, f64)>], px: f64, py: f64) -> f64 {
    let mut best = f64::MAX;
    for ring in rings {
        let n = ring.len();
        for i in 0..n {
            let (a, b) = (ring[i], ring[(i + 1) % n]);
            best = best.min(dseg(px, py, a.0, a.1, b.0, b.1).0);
        }
    }
    best
}

fn merge(v: &mut u16, n1: u16) {
    if *v == 0 {
        *v = n1;
    } else if *v != n1 {
        *v = BLOCK;
    }
}

/// Calls f for every cell whose centre is within r of the shape.
fn for_shape<F: FnMut(usize)>(grid: &Grid, s: &Shape, r: f64, mut f: F) {
    let bb = s.bbox();
    if let Some((ax, ay, bx, by)) = grid.span((bb.0 - r, bb.1 - r, bb.2 + r, bb.3 + r)) {
        for iy in ay..=by {
            for ix in ax..=bx {
                let idx = iy * grid.w + ix;
                let (x, y) = grid.xy(idx);
                if s.sd(x, y) <= r {
                    f(idx);
                }
            }
        }
    }
}

/// Calls f for every cell inside the polygon or within r of it.
fn for_poly<F: FnMut(usize)>(grid: &Grid, pts: &[(f64, f64)], r: f64, mut f: F) {
    let rings = [pts.to_vec()];
    let inside = raster_parity(grid, &rings);
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for p in pts {
        x0 = x0.min(p.0);
        y0 = y0.min(p.1);
        x1 = x1.max(p.0);
        y1 = y1.max(p.1);
    }
    if let Some((ax, ay, bx, by)) = grid.span((x0 - r, y0 - r, x1 + r, y1 + r)) {
        for iy in ay..=by {
            for ix in ax..=bx {
                let idx = iy * grid.w + ix;
                let (x, y) = grid.xy(idx);
                if inside[idx] != 0 || ring_dist(&rings, x, y) <= r {
                    f(idx);
                }
            }
        }
    }
}

struct Input {
    grid: Grid,
    rules: Rules,
    layers: Vec<String>,
    nets: Vec<Net>,
    items: Vec<Item>,
    holes: Vec<(f64, f64, f64)>,
    polys: Vec<Poly>,
    edge: Vec<Vec<(f64, f64)>>,
    planes: Vec<(usize, usize, Vec<Vec<(f64, f64)>>)>, // (net, cluster, rings)
    zones: Vec<(usize, usize, f64, Vec<Vec<(f64, f64)>>)>, // (net, layer, clearance, rings): filled pours on signal layers
}

fn parse(text: &str) -> Input {
    let mut grid = Grid { g: 0.05, x0: 0.0, y0: 0.0, w: 0, h: 0 };
    let mut rules = Rules { edge: 0.2, hole: 0.15, h2h: 0.2, padweb: 0.1, hs_guard: 0.15, hs_via: 0.2, plane_margin: 0.3 };
    let (mut layers, mut nets, mut items, mut holes, mut polys, mut edge, mut planes) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::<(usize, usize, Vec<Vec<(f64, f64)>>)>::new());
    let mut zones: Vec<(usize, usize, f64, Vec<Vec<(f64, f64)>>)> = Vec::new();
    let mut ring_to_zone = false;
    let pts = |v: &[f64]| -> Vec<(f64, f64)> { v.chunks(2).map(|c| (c[0], c[1])).collect() };
    let id = |x: f64| -> usize { if x < 0.0 { NO_NET } else { x as usize } };
    for (ln, line) in text.lines().enumerate() {
        let mut it = line.split_ascii_whitespace();
        let Some(tag) = it.next() else { continue };
        if tag == "layers" {
            layers = it.map(|s| s.to_string()).collect();
            assert_eq!(layers.len(), NL, "this build routes exactly {NL} signal layers");
            continue;
        }
        if tag == "net" {
            let _id: usize = it.next().unwrap().parse().unwrap();
            let name = it.next().unwrap().to_string();
            let v: Vec<f64> = it.map(|s| s.parse().unwrap()).collect();
            assert_eq!(_id, nets.len(), "line {}: net ids must count up from 0", ln + 1);
            let flags = v[4] as u32;
            nets.push(Net { name, class_w: v[0], clr: v[1], via_d: v[2], via_drill: v[3], route: flags & 1 != 0, hs: flags & 2 != 0, w: v[0], k: 0, main: NO_NET, planes: Vec::new(), plane_map: None });
            continue;
        }
        let v: Vec<f64> = it.map(|s| s.parse().unwrap_or_else(|_| panic!("line {}: bad number {s:?}", ln + 1))).collect();
        match tag {
            "grid" => grid.g = v[0],
            "bbox" => {
                grid.x0 = v[0];
                grid.y0 = v[1];
                grid.w = ((v[2] - v[0]) / grid.g).round() as usize + 1;
                grid.h = ((v[3] - v[1]) / grid.g).round() as usize + 1;
            }
            "rule" => rules = Rules { edge: v[0], hole: v[1], h2h: v[2], padweb: v[3], hs_guard: v[4], hs_via: v[5], plane_margin: v[6] },
            "edge" => edge.push(pts(&v[1..])),
            "hole" => holes.push((v[0], v[1], v[2])),
            "pad" => items.push(Item { net: id(v[0]), cluster: id(v[1]), mask: v[2] as u8, shape: Shape::RBox { cx: v[3], cy: v[4], hw: v[5], hh: v[6], r: v[7] }, kind: Kind::Pad, drill: v[8] }),
            "seg" => items.push(Item { net: id(v[0]), cluster: id(v[1]), mask: 1 << (v[2] as u8), shape: Shape::Seg { x1: v[3], y1: v[4], x2: v[5], y2: v[6], r: v[7] / 2.0 }, kind: Kind::Track, drill: 0.0 }),
            "via" => items.push(Item { net: id(v[0]), cluster: id(v[1]), mask: 7, shape: Shape::RBox { cx: v[2], cy: v[3], hw: v[4] / 2.0, hh: v[4] / 2.0, r: v[4] / 2.0 }, kind: Kind::Via, drill: v[5] }),
            "keepout" => polys.push(Poly { mask: v[0] as u8, tracks: v[1] != 0.0, vias: v[2] != 0.0, pts: pts(&v[4..]) }),
            "zone" => {
                zones.push((id(v[0]), v[1] as usize, v[2], Vec::new()));
                ring_to_zone = true;
            }
            "plane" => {
                planes.push((id(v[0]), id(v[1]), Vec::new()));
                ring_to_zone = false;
            }
            "ring" if ring_to_zone => zones.last_mut().expect("ring before zone").3.push(pts(&v[1..])),
            "ring" => planes.last_mut().expect("ring before plane").2.push(pts(&v[1..])),
            _ => panic!("line {}: unknown record {tag:?}", ln + 1),
        }
    }
    assert!(grid.w > 0 && !edge.is_empty(), "the input needs a bbox and a board outline");
    Input { grid, rules, layers, nets, items, holes, polys, edge, planes, zones }
}

fn build(inp: Input, threads: usize) -> Ctx {
    let Input { grid, rules, layers, mut nets, items, holes, polys, edge, planes, zones } = inp;
    let n = grid.n();
    let g = grid.g;

    // ---- clusters, open clusters (tasks), routed width per net
    let nclusters = items.iter().filter(|i| i.cluster != NO_NET).map(|i| i.cluster + 1).max().unwrap_or(0);
    let mut net_items: Vec<Vec<usize>> = vec![Vec::new(); nets.len()];
    let mut csize = vec![0usize; nclusters];
    for (i, it) in items.iter().enumerate() {
        if it.net != NO_NET && it.cluster != NO_NET {
            net_items[it.net].push(i);
            csize[it.cluster] += 1;
        }
    }
    let mut net_clusters: Vec<Vec<usize>> = vec![Vec::new(); nets.len()];
    for (ni, its) in net_items.iter().enumerate() {
        for &i in its {
            let c = items[i].cluster;
            if !net_clusters[ni].contains(&c) {
                net_clusters[ni].push(c);
            }
        }
    }
    let mut tasks: Vec<Task> = Vec::new();
    let mut net_tasks: Vec<Vec<usize>> = vec![Vec::new(); nets.len()];
    for ni in 0..nets.len() {
        if net_clusters[ni].len() < 2 {
            continue;
        }
        if !nets[ni].route {
            eprintln!("warning: {} has {} separate pieces but is not routed here (hand-routed class)", nets[ni].name, net_clusters[ni].len());
            continue;
        }
        let main = *net_clusters[ni].iter().max_by_key(|&&c| (csize[c], usize::MAX - c)).unwrap();
        nets[ni].main = main;
        // every open piece has to be entered somewhere: its roomiest pad, via or track decides
        let mut minpad = f64::MAX;
        for &cl in &net_clusters[ni] {
            if cl != main {
                let roomiest = net_items[ni].iter().filter(|&&i| items[i].cluster == cl).map(|&i| items[i].shape.min_dim()).fold(0.0, f64::max);
                minpad = minpad.min(roomiest);
            }
        }
        // The track has to fit inside the smallest pad it starts from with a grid cell to spare.  A
        // width just above the thin class would be checked as if it were a wide track, so it drops
        // to the thin width instead.
        let mut w = (((minpad - 0.08) * 100.0).floor() / 100.0).clamp(0.1, nets[ni].class_w.max(0.1));
        if w > THIN_MAX && w < 0.15 {
            w = 0.1;
        }
        nets[ni].w = w;
        nets[ni].k = if nets[ni].w <= THIN_MAX { 0 } else { 1 };
        for &c in &net_clusters[ni] {
            if c != main {
                net_tasks[ni].push(tasks.len());
                tasks.push(Task { net: ni, cluster: c, est: 0.0, pos: (0, 0) });
            }
        }
    }
    let has_tasks: Vec<bool> = net_tasks.iter().map(|t| !t.is_empty()).collect();

    // ---- class half-widths and clearances
    let mut hk = [0.05f64, 0.125, 0.2];
    let mut ck = [0.0f64; NK];
    for (ni, nt) in nets.iter().enumerate() {
        if has_tasks[ni] {
            hk[nt.k] = hk[nt.k].max(nt.w / 2.0);
            hk[2] = hk[2].max(nt.via_d / 2.0);
            ck[nt.k] = ck[nt.k].max(nt.clr);
            ck[2] = ck[2].max(nt.clr);
        }
    }
    let cmin = nets.iter().map(|x| x.clr).fold(f64::MAX, f64::min);
    for c in ck.iter_mut() {
        *c = c.max(cmin);
    }

    // ---- stamps of routed copper
    let mut r2t = vec![[0.0; NK]; nets.len()];
    let mut r2v = vec![[0.0; NK]; nets.len()];
    let mut offs_t = vec![Vec::new(); nets.len()];
    let mut offs_v = vec![Vec::new(); nets.len()];
    let mut r2max = 0.0f64;
    for (ni, nt) in nets.iter().enumerate() {
        if !has_tasks[ni] {
            continue;
        }
        for k in 0..NK {
            let c = nt.clr.max(ck[k]);
            r2t[ni][k] = (infl(nt.w / 2.0 + c + hk[k], g) / g).powi(2);
            r2v[ni][k] = (infl(nt.via_d / 2.0 + c + hk[k], g) / g).powi(2);
            offs_t[ni].push(disc(r2t[ni][k]));
            offs_v[ni].push(disc(r2v[ni][k]));
            r2max = r2max.max(r2v[ni][k]).max(r2t[ni][k]);
        }
    }
    let vdr = nets.iter().map(|x| x.via_drill).fold(0.0, f64::max) / 2.0;
    let offs_hole = disc((infl(vdr + rules.h2h + vdr, g) / g).powi(2));
    let offs_scan: Vec<(i32, i32, i32)> = disc(r2max).into_iter().map(|(dx, dy)| (dx, dy, dx * dx + dy * dy)).collect();
    let rmax = r2max.sqrt().ceil() as i32 + 1;

    // ---- the board itself: outline, holes, copper, keep-outs
    let inside = raster_parity(&grid, &edge);
    let mut edist = vec![0f32; n];
    let rows = (grid.h + threads - 1) / threads;
    std::thread::scope(|s| {
        for (ci, chunk) in edist.chunks_mut(rows * grid.w).enumerate() {
            let edge = &edge;
            s.spawn(move || {
                for (j, v) in chunk.iter_mut().enumerate() {
                    let (x, y) = grid.xy(ci * rows * grid.w + j);
                    *v = ring_dist(edge, x, y) as f32;
                }
            });
        }
    });
    let mut fixed: Vec<Vec<u16>> = vec![vec![0u16; n]; NK * NL];
    let mut vblock = vec![0u8; n];
    for k in 0..NK {
        let lim = (rules.edge + hk[k] + 0.002) as f32;
        for l in 0..NL {
            let m = &mut fixed[k * NL + l];
            for idx in 0..n {
                if inside[idx] == 0 || edist[idx] <= lim {
                    m[idx] = BLOCK;
                }
            }
        }
    }
    for &(x, y, r) in &holes {
        let s = Shape::RBox { cx: x, cy: y, hw: r, hh: r, r };
        for k in 0..NK {
            for l in 0..NL {
                let m = &mut fixed[k * NL + l];
                for_shape(&grid, &s, infl(rules.hole + hk[k], g), |idx| m[idx] = BLOCK);
            }
        }
        for_shape(&grid, &s, infl(rules.h2h + vdr, g), |idx| vblock[idx] = 1);
    }
    for it in &items {
        let (n1, clr, hs) = if it.net == NO_NET { (NONE, cmin, false) } else { ((it.net + 1) as u16, nets[it.net].clr, nets[it.net].hs) };
        for k in 0..NK {
            let mut c = clr.max(ck[k]);
            if hs && it.kind != Kind::Pad {
                c = c.max(if k == 2 { rules.hs_via } else { rules.hs_guard });
            }
            let r = infl(c + hk[k], g);
            for l in 0..NL {
                if it.mask & (1 << l) != 0 {
                    let m = &mut fixed[k * NL + l];
                    for_shape(&grid, &it.shape, r, |idx| merge(&mut m[idx], n1));
                }
            }
        }
        if it.kind == Kind::Pad {
            for_shape(&grid, &it.shape, infl(hk[2] + rules.padweb, g), |idx| vblock[idx] = 1);
        }
        if it.drill > 0.0 {
            let (cx, cy) = it.shape.anchor(0.0, 0.0);
            let s = Shape::RBox { cx, cy, hw: it.drill / 2.0, hh: it.drill / 2.0, r: it.drill / 2.0 };
            for_shape(&grid, &s, infl(rules.h2h + vdr, g), |idx| vblock[idx] = 1);
        }
    }
    // Filled pours on the signal layers (switch nodes, local supply islands) are copper like any
    // other: a track of another net across one would cut it in two.
    for (zn, zl, zc, rings) in &zones {
        if *zn == NO_NET || rings.is_empty() {
            continue;
        }
        let inside = raster_parity(&grid, rings);
        let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
        for p in rings.iter().flatten() {
            x0 = x0.min(p.0);
            y0 = y0.min(p.1);
            x1 = x1.max(p.0);
            y1 = y1.max(p.1);
        }
        for k in 0..NK {
            let r = infl(zc.max(nets[*zn].clr).max(ck[k]) + hk[k], g);
            let m = &mut fixed[k * NL + *zl];
            if let Some((ax, ay, bx, by)) = grid.span((x0 - r, y0 - r, x1 + r, y1 + r)) {
                for iy in ay..=by {
                    for ix in ax..=bx {
                        let idx = iy * grid.w + ix;
                        let (x, y) = grid.xy(idx);
                        if inside[idx] != 0 || ring_dist(rings, x, y) <= r {
                            merge(&mut m[idx], (*zn + 1) as u16);
                        }
                    }
                }
            }
        }
    }
    for p in &polys {
        if p.tracks {
            for k in 0..2 {
                for l in 0..NL {
                    if p.mask & (1 << l) != 0 {
                        let m = &mut fixed[k * NL + l];
                        for_poly(&grid, &p.pts, infl(hk[k], g), |idx| m[idx] = BLOCK);
                    }
                }
            }
        }
        if p.vias {
            for_poly(&grid, &p.pts, infl(hk[2], g), |idx| vblock[idx] = 1);
        }
    }

    // ---- where routes may start and end
    let mut core: Vec<Vec<u16>> = vec![vec![0u16; n]; NL];
    let mut node0: Vec<Vec<u32>> = vec![vec![0u32; n]; NL];
    let mut item_cells: Vec<Vec<(u8, u32)>> = vec![Vec::new(); items.len()];
    let mut forced = 0;
    for pass in [Kind::Pad, Kind::Via, Kind::Track] {
        for (i, it) in items.iter().enumerate() {
            if it.kind != pass || it.net == NO_NET || !has_tasks[it.net] || it.cluster == NO_NET {
                continue;
            }
            let h = nets[it.net].w / 2.0;
            let n1 = (it.net + 1) as u16;
            let mut claim = |l: usize, idx: usize, is_core: bool, cells: &mut Vec<(u8, u32)>| {
                let nd = node0[l][idx];
                if nd == 0 {
                    node0[l][idx] = (i + 1) as u32;
                } else if items[nd as usize - 1].net != it.net {
                    return;
                }
                if is_core {
                    core[l][idx] = n1;
                }
                if !cells.contains(&(l as u8, idx as u32)) {
                    cells.push((l as u8, idx as u32));
                }
            };
            let mut cells = Vec::new();
            for l in 0..NL {
                if it.mask & (1 << l) == 0 {
                    continue;
                }
                match it.kind {
                    Kind::Pad | Kind::Via => {
                        let before = cells.len();
                        for_shape(&grid, &it.shape, -h - 1e-9, |idx| claim(l, idx, true, &mut cells));
                        if cells.len() == before {
                            let (cx, cy) = it.shape.anchor(0.0, 0.0);
                            claim(l, grid.near(cx, cy), false, &mut cells);
                            forced += 1;
                        }
                    }
                    Kind::Track => {
                        if let Shape::Seg { x1, y1, x2, y2, r } = it.shape {
                            let len = ((x2 - x1).powi(2) + (y2 - y1).powi(2)).sqrt();
                            let steps = (len / (g / 3.0)).ceil().max(1.0) as usize;
                            for s in 0..=steps {
                                let t = s as f64 / steps as f64;
                                let idx = grid.near(x1 + t * (x2 - x1), y1 + t * (y2 - y1));
                                let (x, y) = grid.xy(idx);
                                let d = dseg(x, y, x1, y1, x2, y2).0;
                                claim(l, idx, d + h <= r + 1e-9, &mut cells);
                            }
                        }
                    }
                }
            }
            item_cells[i] = cells;
        }
    }
    let w = grid.w as i32;
    let item_bbox: Vec<[i32; 4]> = item_cells
        .iter()
        .map(|cs| {
            let mut b = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
            for &(_, idx) in cs {
                let (x, y) = (idx as i32 % w, idx as i32 / w);
                b = [b[0].min(x), b[1].min(y), b[2].max(x), b[3].max(y)];
            }
            b
        })
        .collect();

    // ---- planes: where a via of the net lands in solid copper of one of its islands
    let mut plane_maps: Vec<Vec<u8>> = Vec::new();
    let er = disc((rules.plane_margin / g).powi(2));
    let mut jobs: Vec<(usize, Vec<(usize, &Vec<Vec<(f64, f64)>>)>)> = Vec::new();
    for (ni, cl, rings) in &planes {
        if *ni == NO_NET || *cl == NO_NET || !has_tasks[*ni] {
            continue;
        }
        if nets[*ni].plane_map.is_none() {
            nets[*ni].plane_map = Some(jobs.len());
            jobs.push((*ni, Vec::new()));
        }
        let j = nets[*ni].plane_map.unwrap();
        let val = jobs[j].1.len() + 1;
        nets[*ni].planes.push((*cl, val));
        jobs[j].1.push((val, rings));
    }
    std::thread::scope(|s| {
        let hs: Vec<_> = jobs
            .iter()
            .map(|(_, islands)| {
                let er = &er;
                s.spawn(move || {
                    let mut raw = vec![0u8; n];
                    for (val, rings) in islands {
                        let m = raster_parity(&grid, rings);
                        for idx in 0..n {
                            if m[idx] != 0 {
                                raw[idx] = *val as u8;
                            }
                        }
                    }
                    let mut out = vec![0u8; n];
                    let (w, h) = (grid.w as i32, grid.h as i32);
                    for idx in 0..n {
                        let v = raw[idx];
                        if v == 0 {
                            continue;
                        }
                        let (x, y) = (idx as i32 % w, idx as i32 / w);
                        if er.iter().all(|&(dx, dy)| {
                            let (a, b) = (x + dx, y + dy);
                            a >= 0 && b >= 0 && a < w && b < h && raw[(b * w + a) as usize] == v
                        }) {
                            out[idx] = v;
                        }
                    }
                    out
                })
            })
            .collect();
        for h in hs {
            plane_maps.push(h.join().unwrap());
        }
    });

    // ---- a rough length per task, for the order
    for t in tasks.iter_mut() {
        let mut best = f64::MAX;
        let mut first = None;
        for &i in &net_items[t.net] {
            if items[i].cluster != t.cluster {
                continue;
            }
            if first.is_none() {
                first = item_cells[i].first().copied();
            }
            let a = items[i].shape.bbox();
            let (ax, ay) = ((a.0 + a.2) / 2.0, (a.1 + a.3) / 2.0);
            for &j in &net_items[t.net] {
                if items[j].cluster != t.cluster {
                    best = best.min(items[j].shape.sd(ax, ay).max(0.0));
                }
            }
        }
        if nets[t.net].plane_map.is_some() {
            best = best.min(1.0);
        }
        t.est = best;
        if let Some((_, idx)) = first {
            t.pos = (idx as i32 % w, idx as i32 / w);
        }
    }
    eprintln!(
        "board {}x{} cells at {} mm, {} copper items, {} nets, {} open connections on {} nets; {} start cells forced; classes h {:?} c {:?}",
        grid.w, grid.h, g, items.len(), nets.len(), tasks.len(), has_tasks.iter().filter(|x| **x).count(), forced, hk, ck
    );
    Ctx { grid, nets, items, layers, fixed, core, node0, vblock, plane_maps, item_cells, item_bbox, net_items, net_tasks, net_clusters, nclusters, tasks, r2t, r2v, offs_t, offs_v, offs_hole, offs_scan, rmax }
}

#[derive(Clone, Copy, PartialEq)]
enum End {
    Init(usize),
    Task(usize),
    Plane(usize),
}

#[derive(Clone)]
struct Route {
    cells: Vec<(u8, u32)>,
    vias: Vec<u32>,
    a: End,
    b: End,
    bbox: [i32; 4],
    cost: u64,
}

#[derive(Clone)]
struct Params {
    via_cost: u32,
    lm: [u32; NL],
    soft_base: u32,
    hist_mul: u32,
    max_tries: u16,
    rip_budget: usize,
    max_exp: usize,
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545F4914F6CDD1D)
    }
    fn f(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    fn shuffle<T>(&mut self, v: &mut [T]) {
        for i in (1..v.len()).rev() {
            let j = (self.next() % (i as u64 + 1)) as usize;
            v.swap(i, j);
        }
    }
}

enum Res {
    Done,
    Fail,
    Path(Vec<(u8, u32)>, Option<usize>),
}

struct St<'a> {
    c: &'a Ctx,
    prm: Params,
    dynm: Vec<Vec<u16>>,
    dynhole: Vec<u8>,
    dynvia: Vec<u32>,
    node: Vec<Vec<u32>>,
    hist: Vec<Vec<u16>>,
    g: Vec<u32>,
    ep: Vec<u32>,
    par: Vec<u8>,
    epoch: u32,
    uf: Vec<u32>,
    routed: Vec<Option<Route>>,
    rips: usize,
    /// What the last search saw: cells expanded and the box they span.
    last: (usize, [i32; 4]),
}

impl<'a> St<'a> {
    fn new(c: &'a Ctx, prm: Params) -> Self {
        let n = c.grid.n();
        St {
            c,
            prm,
            dynm: vec![vec![0u16; n]; NK * NL],
            dynhole: vec![0u8; n],
            dynvia: vec![0u32; n],
            node: c.node0.clone(),
            hist: vec![vec![0u16; n]; NL],
            g: vec![0u32; NL * n + 1],
            ep: vec![0u32; NL * n + 1],
            par: vec![0u8; NL * n + 1],
            epoch: 0,
            uf: (0..(c.nclusters + c.tasks.len()) as u32).collect(),
            routed: vec![None; c.tasks.len()],
            rips: 0,
            last: (0, [0; 4]),
        }
    }

    fn find(&mut self, mut e: usize) -> usize {
        while self.uf[e] as usize != e {
            let p = self.uf[e] as usize;
            self.uf[e] = self.uf[p];
            e = p;
        }
        e
    }

    fn union(&mut self, a: usize, b: usize) {
        let (ra, rb) = (self.find(a), self.find(b));
        if ra != rb {
            self.uf[ra] = rb as u32;
        }
    }

    /// (net, union-find element) of what a node map entry names.
    fn elem(&self, nd: u32) -> (usize, usize) {
        let id = nd as usize - 1;
        if id < self.c.items.len() {
            (self.c.items[id].net, self.c.items[id].cluster)
        } else {
            let t = id - self.c.items.len();
            (self.c.tasks[t].net, self.c.nclusters + t)
        }
    }

    fn end_elem(&self, e: End) -> usize {
        match e {
            End::Init(c) | End::Plane(c) => c,
            End::Task(t) => self.c.nclusters + t,
        }
    }

    #[inline]
    fn pass_pen(&self, l: usize, idx: usize, n1: u16, k: usize, soft: bool) -> Option<u32> {
        let c = self.c;
        if c.core[l][idx] == n1 {
            return Some(0);
        }
        let f = c.fixed[k * NL + l][idx];
        if f != 0 && f != n1 {
            return None;
        }
        let d = self.dynm[k * NL + l][idx];
        if d == 0 || d == n1 {
            Some(0)
        } else if soft {
            Some(self.prm.soft_base + self.hist[l][idx] as u32 * self.prm.hist_mul)
        } else {
            None
        }
    }

    #[inline]
    fn via_pen(&self, idx: usize, n1: u16, soft: bool) -> Option<u32> {
        let c = self.c;
        if c.vblock[idx] != 0 || self.dynhole[idx] != 0 {
            return None;
        }
        let mut pen = 0;
        for l in 0..NL {
            let f = c.fixed[2 * NL + l][idx];
            if f != 0 && f != n1 {
                return None;
            }
            let d = self.dynm[2 * NL + l][idx];
            if d != 0 && d != n1 {
                if !soft {
                    return None;
                }
                pen += 4 * self.prm.soft_base + self.hist[l][idx] as u32 * self.prm.hist_mul;
            }
        }
        Some(pen)
    }

    fn search(&mut self, t: usize, soft: bool) -> Res {
        self.search_from(self.c.tasks[t].net, self.c.tasks[t].cluster, soft)
    }

    /// Connects the piece of a net that holds cluster cl to any other piece of it.
    fn search_from(&mut self, net: usize, cl: usize, soft: bool) -> Res {
        let c = self.c;
        let nn = &c.nets[net];
        let (k, n1) = (nn.k, (net + 1) as u16);
        let x = self.find(cl);
        let cells = c.grid.n();
        let (w, h) = (c.grid.w as i32, c.grid.h as i32);
        let goal = NL * cells;
        let ni = c.items.len();

        let mut srcs: Vec<(u8, u32)> = Vec::new();
        let mut tb = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
        let mut any = false;
        for &i in &c.net_items[net] {
            if self.find(c.items[i].cluster) == x {
                srcs.extend_from_slice(&c.item_cells[i]);
            } else if !c.item_cells[i].is_empty() {
                any = true;
                let b = c.item_bbox[i];
                tb = [tb[0].min(b[0]), tb[1].min(b[1]), tb[2].max(b[2]), tb[3].max(b[3])];
            }
        }
        for &u in &c.net_tasks[net] {
            if self.routed[u].is_none() {
                continue;
            }
            let same = self.find(c.nclusters + u) == x;
            let r = self.routed[u].as_ref().unwrap();
            if same {
                srcs.extend_from_slice(&r.cells);
            } else {
                any = true;
                let b = r.bbox;
                tb = [tb[0].min(b[0]), tb[1].min(b[1]), tb[2].max(b[2]), tb[3].max(b[3])];
            }
        }
        let mut open_planes: Vec<(usize, usize)> = Vec::new();
        for &(pc, val) in &nn.planes {
            if self.find(pc) != x {
                open_planes.push((pc, val));
            }
        }
        let others = c.net_clusters[net].iter().any(|&o| self.uf_root_ro(o) != x);
        if !others {
            return Res::Done;
        }
        if !any && open_planes.is_empty() {
            return Res::Fail;
        }
        let pmap = nn.plane_map.filter(|_| !open_planes.is_empty());
        let lmin = *self.prm.lm.iter().min().unwrap();
        let use_h = pmap.is_none() && any;
        let hfun = |idx: usize| -> u32 {
            if !use_h {
                return 0;
            }
            let (ix, iy) = (idx as i32 % w, idx as i32 / w);
            let dx = (tb[0] - ix).max(ix - tb[2]).max(0);
            let dy = (tb[1] - iy).max(iy - tb[3]).max(0);
            (10 * (dx.max(dy) - dx.min(dy)) + 14 * dx.min(dy)) as u32 * lmin
        };

        self.epoch += 1;
        let ep = self.epoch;
        let mut heap: BinaryHeap<Reverse<(u32, u32)>> = BinaryHeap::new();
        for &(l, idx) in &srcs {
            let nidx = l as usize * cells + idx as usize;
            self.g[nidx] = 0;
            self.ep[nidx] = ep;
            self.par[nidx] = 255;
            heap.push(Reverse((hfun(idx as usize), nidx as u32)));
        }
        let mut found: Option<(usize, Option<usize>)> = None;
        let mut goal_from = (0usize, 0usize);
        let mut exp = 0usize;
        let mut seen = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
        while let Some(Reverse((f, nidx))) = heap.pop() {
            let nidx = nidx as usize;
            if nidx == goal {
                if f == self.g[goal] {
                    found = Some((goal_from.0, Some(goal_from.1)));
                    break;
                }
                continue;
            }
            let (l, idx) = (nidx / cells, nidx % cells);
            let gn = self.g[nidx];
            if f != gn + hfun(idx) {
                continue;
            }
            exp += 1;
            if exp > self.prm.max_exp {
                break;
            }
            let nd = self.node[l][idx];
            if nd != 0 && gn > 0 {
                let (onet, e) = self.elem(nd);
                if onet == net && self.find(e) != x {
                    found = Some((nidx, None));
                    break;
                }
            }
            let vp = self.via_pen(idx, n1, soft);
            if let (Some(pm), Some(pen)) = (pmap, vp) {
                let v = c.plane_maps[pm][idx] as usize;
                if v != 0 {
                    if let Some(&(pc, _)) = open_planes.iter().find(|p| p.1 == v) {
                        let ng = gn + self.prm.via_cost + pen;
                        if self.ep[goal] != ep || ng < self.g[goal] {
                            self.ep[goal] = ep;
                            self.g[goal] = ng;
                            goal_from = (nidx, pc);
                            heap.push(Reverse((ng, goal as u32)));
                        }
                    }
                }
            }
            let (ix, iy) = (idx as i32 % w, idx as i32 / w);
            seen = [seen[0].min(ix), seen[1].min(iy), seen[2].max(ix), seen[3].max(iy)];
            for d in 0..8 {
                let (nx, ny) = (ix + DX[d], iy + DY[d]);
                if nx < 0 || ny < 0 || nx >= w || ny >= h {
                    continue;
                }
                let j = (ny * w + nx) as usize;
                if let Some(pen) = self.pass_pen(l, j, n1, k, soft) {
                    let ng = gn + (if d % 2 == 0 { 10 } else { 14 }) * self.prm.lm[l] + pen;
                    let nj = l * cells + j;
                    if self.ep[nj] != ep || ng < self.g[nj] {
                        self.ep[nj] = ep;
                        self.g[nj] = ng;
                        self.par[nj] = d as u8;
                        heap.push(Reverse((ng + hfun(j), nj as u32)));
                    }
                }
            }
            if let Some(pen) = vp {
                for l2 in 0..NL {
                    if l2 == l {
                        continue;
                    }
                    if let Some(p2) = self.pass_pen(l2, idx, n1, k, soft) {
                        let ng = gn + self.prm.via_cost + pen + p2;
                        let nj = l2 * cells + idx;
                        if self.ep[nj] != ep || ng < self.g[nj] {
                            self.ep[nj] = ep;
                            self.g[nj] = ng;
                            self.par[nj] = 8 + l as u8;
                            heap.push(Reverse((ng + hfun(idx), nj as u32)));
                        }
                    }
                }
            }
        }
        self.last = (exp, seen);
        let Some((mut cur, plane)) = found else { return Res::Fail };
        let mut path = Vec::new();
        loop {
            let (l, idx) = (cur / cells, cur % cells);
            path.push((l as u8, idx as u32));
            let p = self.par[cur];
            if p == 255 {
                break;
            }
            cur = if p < 8 {
                let (ix, iy) = (idx as i32 % w - DX[p as usize], idx as i32 / w - DY[p as usize]);
                l * cells + (iy * w + ix) as usize
            } else {
                (p - 8) as usize * cells + idx
            };
        }
        path.reverse();
        let _ = ni;
        Res::Path(path, plane)
    }

    fn uf_root_ro(&self, mut e: usize) -> usize {
        while self.uf[e] as usize != e {
            e = self.uf[e] as usize;
        }
        e
    }

    fn octile(&self, l: usize, a: usize, b: usize, n1: u16, k: usize) -> Option<Vec<usize>> {
        let w = self.c.grid.w as i32;
        let (ax, ay, bx, by) = (a as i32 % w, a as i32 / w, b as i32 % w, b as i32 / w);
        let (dx, dy) = (bx - ax, by - ay);
        let (sx, sy) = (dx.signum(), dy.signum());
        let nd = dx.abs().min(dy.abs());
        let ns = dx.abs().max(dy.abs()) - nd;
        let (tx, ty) = if dx.abs() > dy.abs() { (sx, 0) } else { (0, sy) };
        'order: for order in 0..2 {
            let phases = if order == 0 { [(sx, sy, nd), (tx, ty, ns)] } else { [(tx, ty, ns), (sx, sy, nd)] };
            let mut cells = Vec::with_capacity((nd + ns + 1) as usize);
            let (mut x, mut y) = (ax, ay);
            cells.push(a);
            for (px, py, cnt) in phases {
                for _ in 0..cnt {
                    x += px;
                    y += py;
                    let idx = (y * w + x) as usize;
                    if self.pass_pen(l, idx, n1, k, false).is_none() {
                        continue 'order;
                    }
                    cells.push(idx);
                }
            }
            return Some(cells);
        }
        None
    }

    /// Replaces staircases by the straightest legal run of 45 degree and straight pieces.
    fn smooth(&self, path: &[(u8, u32)], n1: u16, k: usize) -> Vec<(u8, u32)> {
        let lmin = ((self.c.nets[n1 as usize - 1].w + 0.25) / 1.414 / self.c.grid.g).ceil() as usize + 1;
        let mut out = Vec::with_capacity(path.len());
        let mut i = 0;
        while i < path.len() {
            let l = path[i].0;
            let mut j = i;
            while j + 1 < path.len() && path[j + 1].0 == l {
                j += 1;
            }
            let run: Vec<usize> = path[i..=j].iter().map(|p| p.1 as usize).collect();
            let mut sm: Vec<usize> = vec![run[0]];
            let mut a = 0;
            while a + 1 < run.len() {
                let mut span = run.len() - 1 - a;
                loop {
                    if span <= 1 {
                        sm.push(run[a + 1]);
                        a += 1;
                        break;
                    }
                    if let Some(seg) = self.octile(l as usize, run[a], run[a + span], n1, k) {
                        sm.extend_from_slice(&seg[1..]);
                        a += span;
                        break;
                    }
                    span = if span > 6 { span * 2 / 3 } else { span - 1 };
                }
            }
            self.long_ends(l as usize, &mut sm, n1, k, lmin);
            out.extend(sm.into_iter().map(|x| (l, x as u32)));
            i = j + 1;
        }
        out
    }

    /// KiCad's DRC calls a short first or last segment that sits on the middle of another track
    /// dangling (both of its ends touch the same copper).  Where there is room the first two
    /// straight pieces of a run trade places, so that the long one starts it; same at the end.
    fn long_ends(&self, l: usize, run: &mut Vec<usize>, n1: u16, k: usize, lmin: usize) {
        let (w, h) = (self.c.grid.w as i32, self.c.grid.h as i32);
        let dir = |a: usize, b: usize| -> (i32, i32) { (b as i32 % w - a as i32 % w, b as i32 / w - a as i32 / w) };
        for at_end in [false, true] {
            if run.len() < 3 {
                return;
            }
            if at_end {
                run.reverse();
            }
            let d1 = dir(run[0], run[1]);
            let mut c1 = 1;
            while c1 + 1 < run.len() && dir(run[c1], run[c1 + 1]) == d1 {
                c1 += 1;
            }
            if c1 < lmin && c1 + 1 < run.len() {
                let d2 = dir(run[c1], run[c1 + 1]);
                let mut c2 = 1;
                while c1 + c2 + 1 < run.len() && dir(run[c1 + c2], run[c1 + c2 + 1]) == d2 {
                    c2 += 1;
                }
                if c2 > c1 {
                    let (mut x, mut y) = (run[0] as i32 % w, run[0] as i32 / w);
                    let mut alt = Vec::with_capacity(c1 + c2);
                    'walk: for (d, cnt) in [(d2, c2), (d1, c1)] {
                        for _ in 0..cnt {
                            x += d.0;
                            y += d.1;
                            if x < 0 || y < 0 || x >= w || y >= h || self.pass_pen(l, (y * w + x) as usize, n1, k, false).is_none() {
                                break 'walk;
                            }
                            alt.push((y * w + x) as usize);
                        }
                    }
                    if alt.len() == c1 + c2 {
                        run.splice(1..=c1 + c2, alt);
                    }
                }
            }
            if at_end {
                run.reverse();
            }
        }
    }

    fn vias_of(cells: &[(u8, u32)], plane: bool) -> Vec<u32> {
        let mut v = Vec::new();
        for p in cells.windows(2) {
            if p[0].0 != p[1].0 && !v.contains(&p[0].1) {
                v.push(p[0].1);
            }
        }
        if plane {
            let last = cells.last().unwrap().1;
            if !v.contains(&last) {
                v.push(last);
            }
        }
        v
    }

    fn legal(&self, cells: &[(u8, u32)], vias: &[u32], n1: u16, k: usize) -> bool {
        cells.iter().all(|&(l, idx)| self.pass_pen(l as usize, idx as usize, n1, k, false).is_some())
            && vias.iter().all(|&idx| self.via_pen(idx as usize, n1, false).is_some())
    }

    fn commit(&mut self, t: usize, path: Vec<(u8, u32)>, plane: Option<usize>) {
        let c = self.c;
        let net = c.tasks[t].net;
        let (n1, k) = ((net + 1) as u16, c.nets[net].k);
        let cells = self.smooth(&path, n1, k);
        let vias = Self::vias_of(&cells, plane.is_some());
        let w = c.grid.w as i32;
        let mut bbox = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
        let mut cost = 3000 * vias.len() as u64;
        for (i, &(_, idx)) in cells.iter().enumerate() {
            let (x, y) = (idx as i32 % w, idx as i32 / w);
            bbox = [bbox[0].min(x), bbox[1].min(y), bbox[2].max(x), bbox[3].max(y)];
            if i > 0 && cells[i - 1].0 == cells[i].0 {
                let p = cells[i - 1].1 as i32;
                cost += if p % w != x && p / w != y { 141 } else { 100 };
            }
        }
        let own = End::Init(c.tasks[t].cluster);
        let a = self.support(t, cells[0], net).unwrap_or(own);
        let b = match plane {
            Some(pc) => End::Plane(pc),
            None => self.support(t, *cells.last().unwrap(), net).unwrap_or(own),
        };
        self.install(t, Route { cells, vias, a, b, bbox, cost });
    }

    /// The copper of this net a route end at this cell rests on: a fixed item, or another route.
    fn support(&self, skip: usize, cell: (u8, u32), net: usize) -> Option<End> {
        let c = self.c;
        let nd = c.node0[cell.0 as usize][cell.1 as usize];
        if nd != 0 && c.items[nd as usize - 1].net == net {
            return Some(End::Init(c.items[nd as usize - 1].cluster));
        }
        for &w in &c.net_tasks[net] {
            if w == skip {
                continue;
            }
            if let Some(o) = &self.routed[w] {
                if o.cells.contains(&cell) || o.vias.contains(&cell.1) {
                    return Some(End::Task(w));
                }
            }
        }
        None
    }

    fn install(&mut self, t: usize, r: Route) {
        let c = self.c;
        let net = c.tasks[t].net;
        self.stamp(&r.cells, &r.vias, net, None);
        let id1 = (c.items.len() + t + 1) as u32;
        for &(l, idx) in &r.cells {
            let m = &mut self.node[l as usize][idx as usize];
            if *m == 0 {
                *m = id1;
            }
        }
        for &idx in &r.vias {
            for l in 0..NL {
                let m = &mut self.node[l][idx as usize];
                if *m == 0 {
                    *m = id1;
                }
            }
            self.dynvia[idx as usize] = (t + 1) as u32;
        }
        let e = c.nclusters + t;
        let (ea, eb) = (self.end_elem(r.a), self.end_elem(r.b));
        self.union(e, ea);
        self.union(e, eb);
        self.routed[t] = Some(r);
    }

    fn stamp(&mut self, cells: &[(u8, u32)], vias: &[u32], net: usize, clip: Option<[i32; 4]>) {
        let c = self.c;
        let (w, h) = (c.grid.w as i32, c.grid.h as i32);
        let n1 = (net + 1) as u16;
        let cb = clip.unwrap_or([0, 0, w - 1, h - 1]);
        for k in 0..NK {
            let offs = &c.offs_t[net][k];
            for &(l, idx) in cells {
                let (ix, iy) = (idx as i32 % w, idx as i32 / w);
                let m = &mut self.dynm[k * NL + l as usize];
                for &(dx, dy) in offs {
                    let (x, y) = (ix + dx, iy + dy);
                    if x >= cb[0] && x <= cb[2] && y >= cb[1] && y <= cb[3] {
                        merge(&mut m[(y * w + x) as usize], n1);
                    }
                }
            }
            let offv = &c.offs_v[net][k];
            for &idx in vias {
                let (ix, iy) = (idx as i32 % w, idx as i32 / w);
                for l in 0..NL {
                    let m = &mut self.dynm[k * NL + l];
                    for &(dx, dy) in offv {
                        let (x, y) = (ix + dx, iy + dy);
                        if x >= cb[0] && x <= cb[2] && y >= cb[1] && y <= cb[3] {
                            merge(&mut m[(y * w + x) as usize], n1);
                        }
                    }
                }
            }
        }
        for &idx in vias {
            let (ix, iy) = (idx as i32 % w, idx as i32 / w);
            for &(dx, dy) in &c.offs_hole {
                let (x, y) = (ix + dx, iy + dy);
                if x >= cb[0] && x <= cb[2] && y >= cb[1] && y <= cb[3] {
                    self.dynhole[(y * w + x) as usize] = 1;
                }
            }
        }
    }

    /// Rebuilds the pieces of a net from the ends of its routes.  Returns the routes that join
    /// nothing: both ends in one piece already.  (A route can come to that when what it rested on is
    /// ripped and the copper left at that spot is its own other end.)  Every other route is a bridge,
    /// so the net has exactly one piece more than it has routes missing.
    fn rebuild_uf(&mut self, net: usize) -> Vec<usize> {
        let c = self.c;
        for &cl in &c.net_clusters[net] {
            self.uf[cl] = cl as u32;
        }
        for &u in &c.net_tasks[net] {
            self.uf[c.nclusters + u] = (c.nclusters + u) as u32;
        }
        let mut idle = Vec::new();
        for &u in &c.net_tasks[net] {
            let (a, b) = match &self.routed[u] {
                Some(r) => (r.a, r.b),
                None => continue,
            };
            let (ea, eb) = (self.end_elem(a), self.end_elem(b));
            if self.find(ea) == self.find(eb) {
                idle.push(u);
            }
            self.union(c.nclusters + u, ea);
            self.union(c.nclusters + u, eb);
        }
        idle
    }

    /// Removes routes, and every route that hangs on one of them.  Returns all that went.
    fn rip(&mut self, start: Vec<usize>) -> Vec<usize> {
        let c = self.c;
        let (w, h) = (c.grid.w as i32, c.grid.h as i32);
        let mut all = Vec::new();
        let mut stack = start;
        let mut reg = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
        let mut nets: Vec<usize> = Vec::new();
        loop {
        while let Some(u) = stack.pop() {
            let Some(r) = self.routed[u].take() else { continue };
            let net = c.tasks[u].net;
            // Routes of this net that rest on the one that goes: move them to other copper at the same spot, or take them too.
            let deps: Vec<usize> = c.net_tasks[net].iter().copied().filter(|&v| matches!(&self.routed[v], Some(rv) if rv.a == End::Task(u) || rv.b == End::Task(u))).collect();
            for v in deps {
                let (first, last, a, b) = {
                    let rv = self.routed[v].as_ref().unwrap();
                    (rv.cells[0], *rv.cells.last().unwrap(), rv.a, rv.b)
                };
                let na = if a == End::Task(u) { self.support(v, first, net) } else { Some(a) };
                let nb = if b == End::Task(u) { self.support(v, last, net) } else { Some(b) };
                match (na, nb) {
                    (Some(na), Some(nb)) => {
                        let rv = self.routed[v].as_mut().unwrap();
                        rv.a = na;
                        rv.b = nb;
                    }
                    _ => stack.push(v),
                }
            }
            let id1 = (c.items.len() + u + 1) as u32;
            for &(l, idx) in &r.cells {
                let m = &mut self.node[l as usize][idx as usize];
                if *m == id1 {
                    *m = 0;
                }
            }
            for &idx in &r.vias {
                for l in 0..NL {
                    let m = &mut self.node[l][idx as usize];
                    if *m == id1 {
                        *m = 0;
                    }
                }
                self.dynvia[idx as usize] = 0;
            }
            reg = [reg[0].min(r.bbox[0]), reg[1].min(r.bbox[1]), reg[2].max(r.bbox[2]), reg[3].max(r.bbox[3])];
            if !nets.contains(&net) {
                nets.push(net);
            }
            all.push(u);
        }
            // what is left of these nets must be bridges only: a route that joins nothing goes too,
            // so that its connection is made again where it is needed
            for i in 0..nets.len() {
                let idle = self.rebuild_uf(nets[i]);
                stack.extend(idle);
            }
            if stack.is_empty() {
                break;
            }
        }
        if all.is_empty() {
            return all;
        }
        self.rips += all.len();
        let m = c.rmax;
        let reg = [(reg[0] - m).max(0), (reg[1] - m).max(0), (reg[2] + m).min(w - 1), (reg[3] + m).min(h - 1)];
        for y in reg[1]..=reg[3] {
            let (a, b) = ((y * w + reg[0]) as usize, (y * w + reg[2]) as usize);
            for map in self.dynm.iter_mut() {
                map[a..=b].fill(0);
            }
            self.dynhole[a..=b].fill(0);
        }
        for u in 0..c.tasks.len() {
            if let Some(r) = self.routed[u].take() {
                if r.bbox[0] - m <= reg[2] && r.bbox[2] + m >= reg[0] && r.bbox[1] - m <= reg[3] && r.bbox[3] + m >= reg[1] {
                    self.stamp(&r.cells, &r.vias, c.tasks[u].net, Some(reg));
                }
                self.routed[u] = Some(r);
            }
        }
        for net in nets {
            // cells the ripped routes shared with routes that stay belong to those again
            for &v in &c.net_tasks[net] {
                if let Some(o) = &self.routed[v] {
                    let id1 = (c.items.len() + v + 1) as u32;
                    for &(l, idx) in &o.cells {
                        let m = &mut self.node[l as usize][idx as usize];
                        if *m == 0 {
                            *m = id1;
                        }
                    }
                    for &idx in &o.vias {
                        for l in 0..NL {
                            let m = &mut self.node[l][idx as usize];
                            if *m == 0 {
                                *m = id1;
                            }
                        }
                    }
                }
            }
            self.rebuild_uf(net);
        }
        all
    }

    /// The routed connections of other nets whose clearance halo a new path would enter.
    fn victims(&self, cells: &[(u8, u32)], vias: &[u32], net: usize, k: usize) -> Vec<usize> {
        let c = self.c;
        let (w, h) = (c.grid.w as i32, c.grid.h as i32);
        let ni = c.items.len() as u32;
        let mut seen = vec![false; c.tasks.len()];
        let mut out = Vec::new();
        let mut scan = |l: usize, idx: u32, kk: usize| {
            let (ix, iy) = (idx as i32 % w, idx as i32 / w);
            for &(dx, dy, d2) in &c.offs_scan {
                let (x, y) = (ix + dx, iy + dy);
                if x < 0 || y < 0 || x >= w || y >= h {
                    continue;
                }
                let j = (y * w + x) as usize;
                let nd = self.node[l][j];
                if nd > ni {
                    let u = (nd - ni - 1) as usize;
                    let m = c.tasks[u].net;
                    if m == net || seen[u] {
                        continue;
                    }
                    let r2 = if self.dynvia[j] == (u + 1) as u32 { c.r2v[m][kk] } else { c.r2t[m][kk] };
                    if d2 as f64 <= r2 {
                        seen[u] = true;
                        out.push(u);
                    }
                }
            }
        };
        for &(l, idx) in cells {
            scan(l as usize, idx, k);
        }
        for &idx in vias {
            for l in 0..NL {
                scan(l, idx, 2);
            }
        }
        out
    }

    fn run(&mut self, order: Vec<usize>) {
        let c = self.c;
        let mut q: VecDeque<usize> = order.into();
        let mut tries = vec![0u16; c.tasks.len()];
        let mut failed: Vec<usize> = Vec::new();
        let mut budget = self.prm.rip_budget;
        while let Some(t) = q.pop_front() {
            if self.routed[t].is_some() {
                continue;
            }
            match self.search(t, false) {
                Res::Done => {}
                Res::Path(p, pl) => self.commit(t, p, pl),
                Res::Fail => {
                    if budget == 0 || tries[t] >= self.prm.max_tries {
                        failed.push(t);
                        continue;
                    }
                    tries[t] += 1;
                    let Res::Path(p, pl) = self.search(t, true) else {
                        failed.push(t);
                        continue;
                    };
                    let net = c.tasks[t].net;
                    let (n1, k) = ((net + 1) as u16, c.nets[net].k);
                    let vias = Self::vias_of(&p, pl.is_some());
                    let vict = self.victims(&p, &vias, net, k);
                    if vict.is_empty() {
                        failed.push(t);
                        continue;
                    }
                    for &(l, idx) in &p {
                        let d = self.dynm[k * NL + l as usize][idx as usize];
                        if d != 0 && d != n1 {
                            let hh = &mut self.hist[l as usize][idx as usize];
                            *hh = hh.saturating_add(1);
                        }
                    }
                    let ripped = self.rip(vict);
                    budget = budget.saturating_sub(ripped.len());
                    if self.legal(&p, &vias, n1, k) {
                        self.commit(t, p, pl);
                    } else {
                        failed.push(t);
                    }
                    q.extend(ripped);
                }
            }
        }
        for t in failed {
            if self.routed[t].is_none() {
                if let Res::Path(p, pl) = self.search(t, false) {
                    self.commit(t, p, pl);
                }
            }
        }
    }

    /// The connections still missing: per net in more than one piece, its tasks without a route
    /// (or, should the books ever be wrong, a task of a piece that is cut off).
    fn open(&mut self) -> Vec<usize> {
        let c = self.c;
        let mut v = Vec::new();
        for net in 0..c.nets.len() {
            if c.net_tasks[net].is_empty() {
                continue;
            }
            let x = self.find(c.net_clusters[net][0]);
            if c.net_clusters[net].iter().all(|&o| self.uf_root_ro(o) == x) {
                continue;
            }
            let n0 = v.len();
            v.extend(c.net_tasks[net].iter().copied().filter(|&t| self.routed[t].is_none()));
            if v.len() == n0 {
                let main = self.uf_root_ro(c.nets[net].main);
                v.extend(c.net_tasks[net].iter().copied().find(|&t| self.uf_root_ro(c.tasks[t].cluster) != main));
            }
        }
        v
    }
}

/// Every route must end on copper that is really there: a fixed item, a plane, or a route that is
/// still part of the solution.  Returns what is wrong, if anything.
fn audit(c: &Ctx, sol: &[Option<Route>], open: &[usize]) -> Vec<String> {
    let mut bad = Vec::new();
    let g = &c.grid;
    // 1. Every net the solution calls complete is one piece, going by nothing but where copper lies:
    //    a route touches a fixed item where one of its cells is inside it, and another route where
    //    they share a cell or a via.
    let n = c.nclusters + c.tasks.len();
    let mut uf: Vec<u32> = (0..n as u32).collect();
    fn root(uf: &mut [u32], mut x: usize) -> usize {
        while uf[x] as usize != x {
            let p = uf[uf[x] as usize];
            uf[x] = p;
            x = p as usize;
        }
        x
    }
    for net in 0..c.nets.len() {
        if c.net_tasks[net].is_empty() || open.iter().any(|&t| c.tasks[t].net == net) {
            continue;
        }
        let mut seen: std::collections::HashMap<(u8, u32), usize> = std::collections::HashMap::new();
        for &t in &c.net_tasks[net] {
            let Some(r) = &sol[t] else { continue };
            let me = c.nclusters + t;
            let mut cells = r.cells.clone();
            for &idx in &r.vias {
                cells.extend((0..NL).map(|l| (l as u8, idx)));
            }
            for cell in cells {
                let nd = c.node0[cell.0 as usize][cell.1 as usize];
                if nd != 0 && c.items[nd as usize - 1].net == net {
                    let (a, b) = (root(&mut uf, me), root(&mut uf, c.items[nd as usize - 1].cluster));
                    uf[a] = b as u32;
                }
                match seen.get(&cell) {
                    Some(&o) => {
                        let (a, b) = (root(&mut uf, me), root(&mut uf, o));
                        uf[a] = b as u32;
                    }
                    None => {
                        seen.insert(cell, me);
                    }
                }
            }
            if let End::Plane(pc) = r.b {
                let (a, b) = (root(&mut uf, me), root(&mut uf, pc));
                uf[a] = b as u32;
            }
        }
        let first = root(&mut uf, c.net_clusters[net][0]);
        let cut: Vec<usize> = c.net_clusters[net].iter().copied().filter(|&cl| root(&mut uf, cl) != first).collect();
        if !cut.is_empty() {
            let at = c.net_items[net].iter().filter(|&&i| c.items[i].cluster == cut[0]).find_map(|&i| c.item_cells[i].first().map(|cell| g.xy(cell.1 as usize))).unwrap_or((0.0, 0.0));
            bad.push(format!("{} is called complete, but {} of its {} pieces are not joined to the first, e.g. the one at ({:.2}, {:.2})",
                c.nets[net].name, cut.len(), c.net_clusters[net].len(), at.0, at.1));
        }
    }
    // 2. Every route ends on copper that is really there.
    for (t, r) in sol.iter().enumerate() {
        let Some(r) = r else { continue };
        let net = c.tasks[t].net;
        for (which, e, cell) in [("start", r.a, r.cells[0]), ("end", r.b, *r.cells.last().unwrap())] {
            let (x, y) = g.xy(cell.1 as usize);
            let ok = match e {
                End::Plane(_) => r.vias.contains(&cell.1),
                End::Init(_) => {
                    let nd = c.node0[cell.0 as usize][cell.1 as usize];
                    nd != 0 && c.items[nd as usize - 1].net == net
                }
                End::Task(u) => match &sol[u] {
                    Some(o) => c.tasks[u].net == net && (o.cells.contains(&cell) || o.vias.contains(&cell.1)),
                    None => false,
                },
            };
            if !ok {
                let what = match e {
                    End::Plane(_) => "a plane".to_string(),
                    End::Init(cl) => format!("fixed cluster {cl}"),
                    End::Task(u) => format!("route {u} ({})", if sol[u].is_some() { "present" } else { "gone" }),
                };
                bad.push(format!("{} route {t}: its {which} at ({x:.2}, {y:.2}) on {} claims {what} and finds nothing there", c.nets[net].name, c.layers[cell.0 as usize]));
            }
        }
    }
    bad
}

struct Outcome {
    open: Vec<usize>,
    cost: u64,
    seed: u64,
    rips: usize,
    sol: Vec<Option<Route>>,
}

fn solve(c: &Ctx, start: Option<&Outcome>, seed: u64, first: bool) -> Outcome {
    let mut rng = Rng(seed.wrapping_mul(0x9E3779B97F4A7C15) | 1);
    for _ in 0..4 {
        rng.next();
    }
    let per_mm = (1000.0 / c.grid.g / 10.0) as u32; // one millimetre of straight track in cost units
    let nt = c.tasks.len();
    let mut prm = Params { via_cost: per_mm * 3 / 2, lm: [10, 10, 10], soft_base: 300, hist_mul: 150, max_tries: 10, rip_budget: 4 * nt + 200, max_exp: 6_000_000 };
    if !first {
        prm.via_cost = (per_mm as f64 * (0.5 + 2.5 * rng.f())) as u32;
        prm.lm = [[10, 10, 10], [10, 9, 10], [10, 11, 10], [11, 9, 11], [10, 9, 11], [11, 10, 10]][(rng.next() % 6) as usize];
        prm.soft_base = [200, 300, 500, 800][(rng.next() % 4) as usize];
        prm.hist_mul = [80, 150, 300][(rng.next() % 3) as usize];
    }
    let mut st = St::new(c, prm);
    let order: Vec<usize> = match start {
        None => {
            let jit = if first { 0.0 } else { 0.2 + 0.8 * rng.f() };
            let mut key: Vec<(f64, usize)> = (0..nt).map(|t| (c.tasks[t].est * (1.0 + jit * (rng.f() - 0.5)), t)).collect();
            key.sort_by(|a, b| a.partial_cmp(b).unwrap());
            key.into_iter().map(|x| x.1).collect()
        }
        Some(o) => {
            for (t, r) in o.sol.iter().enumerate() {
                if let Some(r) = r {
                    st.install(t, r.clone());
                }
            }
            let mut open = o.open.clone();
            rng.shuffle(&mut open);
            let mut rip: Vec<usize> = Vec::new();
            if !first {
                let rho = ((0.8 + 5.0 * rng.f()) / c.grid.g) as i32;
                let take = 1 + (rng.next() as usize % open.len().max(1));
                for &t in open.iter().take(take) {
                    let (px, py) = c.tasks[t].pos;
                    for u in 0..nt {
                        if let Some(r) = &st.routed[u] {
                            if r.bbox[0] <= px + rho && r.bbox[2] >= px - rho && r.bbox[1] <= py + rho && r.bbox[3] >= py - rho && !rip.contains(&u) {
                                rip.push(u);
                            }
                        }
                    }
                }
            }
            let mut ripped = st.rip(rip);
            rng.shuffle(&mut ripped);
            if rng.f() < 0.5 {
                open.extend(ripped);
                open
            } else {
                ripped.extend(open);
                ripped
            }
        }
    };
    st.run(order);
    let open = st.open();
    let cost = st.routed.iter().flatten().map(|r| r.cost).sum();
    Outcome { open, cost, seed, rips: st.rips, sol: st.routed }
}

fn emit(c: &Ctx, o: &Outcome) -> String {
    let mut s = String::new();
    let w = c.grid.w as i32;
    let anchor = |net: usize, cell: (u8, u32)| -> Option<(f64, f64)> {
        let nd = c.node0[cell.0 as usize][cell.1 as usize];
        if nd == 0 || c.items[nd as usize - 1].net != net {
            return None;
        }
        let (x, y) = c.grid.xy(cell.1 as usize);
        Some(c.items[nd as usize - 1].shape.anchor(x, y))
    };
    let (mut nseg, mut nvia, mut len) = (0usize, 0usize, [0.0f64; NL]);
    for (t, r) in o.sol.iter().enumerate() {
        let Some(r) = r else { continue };
        let net = c.tasks[t].net;
        let nn = &c.nets[net];
        let cells = &r.cells;
        let mut i = 0;
        while i < cells.len() {
            let l = cells[i].0;
            let mut j = i;
            while j + 1 < cells.len() && cells[j + 1].0 == l {
                j += 1;
            }
            let mut pts: Vec<(f64, f64)> = Vec::new();
            if i == 0 {
                pts.extend(anchor(net, cells[0]));
            }
            pts.push(c.grid.xy(cells[i].1 as usize));
            for m in i + 1..=j {
                if m < j {
                    let (a, b, d) = (cells[m - 1].1 as i32, cells[m].1 as i32, cells[m + 1].1 as i32);
                    if (b % w - a % w, b / w - a / w) == (d % w - b % w, d / w - b / w) {
                        continue;
                    }
                }
                pts.push(c.grid.xy(cells[m].1 as usize));
            }
            if j == cells.len() - 1 {
                pts.extend(anchor(net, cells[j]));
            }
            for p in pts.windows(2) {
                let d = ((p[0].0 - p[1].0).powi(2) + (p[0].1 - p[1].1).powi(2)).sqrt();
                if d > 1e-6 {
                    writeln!(s, "seg {} {} {:.4} {:.4} {:.4} {:.4} {:.3}", nn.name, c.layers[l as usize], p[0].0, p[0].1, p[1].0, p[1].1, nn.w).unwrap();
                    nseg += 1;
                    len[l as usize] += d;
                }
            }
            i = j + 1;
        }
        for &v in &r.vias {
            let (x, y) = c.grid.xy(v as usize);
            writeln!(s, "via {} {:.4} {:.4} {:.3} {:.3}", nn.name, x, y, nn.via_d, nn.via_drill).unwrap();
            nvia += 1;
        }
    }
    for &t in &o.open {
        let (x, y) = c.grid.xy((c.tasks[t].pos.1 * w + c.tasks[t].pos.0) as usize);
        writeln!(s, "open {} {:.3} {:.3}", c.nets[c.tasks[t].net].name, x, y).unwrap();
    }
    eprintln!("{} segments, {} vias; track length per layer {:?} = {:.1?} mm; {} connections left open", nseg, nvia, c.layers, len, o.open.len());
    s
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("usage: twroute BOARD.txt ROUTES.txt [--threads N] [--rounds N] [--seed N]");
        std::process::exit(2);
    }
    let opt = |name: &str, def: u64| -> u64 { args.iter().position(|a| a == name).map(|i| args[i + 1].parse().expect("a number")).unwrap_or(def) };
    let threads = opt("--threads", std::thread::available_parallelism().map(|n| n.get() as u64).unwrap_or(1)) as usize;
    let rounds = opt("--rounds", 12);
    let seed0 = opt("--seed", 1);
    let t0 = Instant::now();
    let text = std::fs::read_to_string(&args[1]).expect("cannot read the board dump");
    let ctx = build(parse(&text), threads);
    eprintln!("maps built in {:.1?}; {} threads", t0.elapsed(), threads);
    for (ni, nt) in ctx.nets.iter().enumerate() {
        if !ctx.net_tasks[ni].is_empty() && nt.w + 1e-9 < nt.class_w {
            eprintln!("note: {} is routed {:.2} mm wide (class {:.2}) because of its smallest open pad", nt.name, nt.w, nt.class_w);
        }
    }
    let mut best: Option<Outcome> = None;
    let mut stale = 0;
    for round in 0..rounds {
        let outs: Vec<Outcome> = std::thread::scope(|s| {
            let hs: Vec<_> = (0..threads as u64)
                .map(|ti| {
                    let (c, b) = (&ctx, best.as_ref());
                    s.spawn(move || solve(c, b, seed0 + round * 1000 + ti, ti == 0))
                })
                .collect();
            hs.into_iter().map(|h| h.join().expect("a routing thread panicked")).collect()
        });
        let spread: Vec<usize> = outs.iter().map(|o| o.open.len()).collect();
        let rips: usize = outs.iter().map(|o| o.rips).sum();
        let cand = outs.into_iter().min_by_key(|o| (o.open.len(), o.cost, o.seed)).unwrap();
        let better = best.as_ref().map_or(true, |b| (cand.open.len(), cand.cost) < (b.open.len(), b.cost));
        eprintln!(
            "round {round}: open per thread min {} max {}, {} rip-ups; best so far {} open ({:.1?})",
            spread.iter().min().unwrap(), spread.iter().max().unwrap(), rips,
            if better { cand.open.len() } else { best.as_ref().unwrap().open.len() }, t0.elapsed()
        );
        if better {
            stale = 0;
            best = Some(cand);
        } else {
            stale += 1;
        }
        if best.as_ref().unwrap().open.is_empty() || stale >= 3 {
            break;
        }
    }
    let best = best.expect("no rounds were run");
    if let Ok(spec) = std::env::var("TWROUTE_PROBE") {
        // TWROUTE_PROBE=x,y lists every route with a cell at that spot
        let v: Vec<f64> = spec.split(',').map(|s| s.parse().unwrap()).collect();
        let at = ctx.grid.near(v[0], v[1]) as u32;
        for (t, r) in best.sol.iter().enumerate() {
            let Some(r) = r else { continue };
            if r.cells.iter().any(|c| c.1 == at) || r.vias.contains(&at) {
                let show = |e: End| match e {
                    End::Init(c) => format!("fixed {c}"),
                    End::Task(u) => format!("route {u}"),
                    End::Plane(c) => format!("plane {c}"),
                };
                let cell = |c: (u8, u32)| { let (x, y) = ctx.grid.xy(c.1 as usize); format!("{}@({x:.2},{y:.2})", ctx.layers[c.0 as usize]) };
                eprintln!("PROBE route {t} {}: {} cells, {} vias, start {} = {}, end {} = {}, via here: {}; cells here: {:?}",
                    ctx.nets[ctx.tasks[t].net].name, r.cells.len(), r.vias.len(), cell(r.cells[0]), show(r.a), cell(*r.cells.last().unwrap()), show(r.b),
                    r.vias.contains(&at), r.cells.iter().enumerate().filter(|c| c.1 .1 == at).map(|c| (c.0, c.1 .0)).collect::<Vec<_>>());
            }
        }
    }
    let wrong = audit(&ctx, &best.sol, &best.open);
    for w in &wrong {
        eprintln!("AUDIT: {w}");
    }
    let mut text = emit(&ctx, &best);
    if !best.open.is_empty() {
        // Why is it open?  Flood from every piece of the net on the finished board.  A piece that
        // reaches next to nothing is boxed in by fixed copper or by its neighbours' pads: that is
        // a placement problem, and it is reported so that the placer can keep clear of the spot.
        let mut st = St::new(&ctx, Params { via_cost: 3000, lm: [10, 10, 10], soft_base: 300, hist_mul: 150, max_tries: 0, rip_budget: 0, max_exp: 6_000_000 });
        for (t, r) in best.sol.iter().enumerate() {
            if let Some(r) = r {
                st.install(t, r.clone());
            }
        }
        let mut done: Vec<usize> = Vec::new();
        for &t in &best.open {
            let net = ctx.tasks[t].net;
            if done.contains(&net) {
                continue;
            }
            done.push(net);
            let mut roots: Vec<usize> = Vec::new();
            let mut boxed = 0;
            for &cl in &ctx.net_clusters[net] {
                let root = st.find(cl);
                if roots.contains(&root) {
                    continue;
                }
                roots.push(root);
                let _ = st.search_from(net, cl, false);
                let (n, _) = st.last;
                if n >= 4000 {
                    continue;
                }
                let cell = ctx.net_items[net].iter().filter(|&&i| ctx.items[i].cluster == cl).find_map(|&i| ctx.item_cells[i].first().copied());
                if let Some((l, idx)) = cell {
                    let (x, y) = ctx.grid.xy(idx as usize);
                    writeln!(text, "boxed {} {} {:.3} {:.3} {}", ctx.nets[net].name, ctx.layers[l as usize], x, y, n).unwrap();
                    eprintln!("open: {} is boxed in at ({:.2}, {:.2}) on {}: a search from there covers {} cells", ctx.nets[net].name, x, y, ctx.layers[l as usize], n);
                    boxed += 1;
                }
            }
            if boxed == 0 {
                let soft = matches!(st.search(t, true), Res::Path(..));
                eprintln!("open: {} has room at both ends; {}", ctx.nets[net].name, if soft { "ripping up other nets would connect it, the rip-up budget ran out" } else { "fixed copper separates them" });
                let (x, y) = ctx.grid.xy((ctx.tasks[t].pos.1 * ctx.grid.w as i32 + ctx.tasks[t].pos.0) as usize);
                writeln!(text, "stuck {} {:.3} {:.3} {}", ctx.nets[net].name, x, y, soft as u8).unwrap();
            }
        }
    }
    std::fs::write(&args[2], text).expect("cannot write the routes");
    eprintln!("done in {:.1?} (seed {})", t0.elapsed(), best.seed);
    std::process::exit(if !wrong.is_empty() { 4 } else if best.open.is_empty() { 0 } else { 3 });
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEAD: &str = "grid 0.05\nbbox 0 0 10 6\nrule 0.25 0.16 0.21 0.1 0.15 0.2 0.3\nlayers F.Cu In2.Cu B.Cu\n\
        net 0 A 0.2 0.1 0.45 0.2 1\nnet 1 B 0.2 0.1 0.45 0.2 1\nedge 4 0 0 10 0 10 6 0 6\n\
        pad 0 0 1 1.0 3.0 0.25 0.25 0.0 0\npad 0 1 1 9.0 3.0 0.25 0.25 0.0 0\n";

    fn route(extra: &str) -> (Outcome, String, Vec<String>) {
        let ctx = build(parse(&format!("{HEAD}{extra}")), 2);
        let out = solve(&ctx, None, 1, true);
        let text = emit(&ctx, &out);
        let wrong = audit(&ctx, &out.sol, &out.open);
        (out, text, wrong)
    }

    /// (layer, x1, y1, x2, y2, width) of every emitted segment of a net
    fn segs(text: &str, net: &str) -> Vec<(String, f64, f64, f64, f64, f64)> {
        text.lines()
            .filter_map(|l| {
                let f: Vec<&str> = l.split_whitespace().collect();
                if f.len() == 8 && f[0] == "seg" && f[1] == net {
                    let v: Vec<f64> = f[3..].iter().map(|s| s.parse().unwrap()).collect();
                    Some((f[2].to_string(), v[0], v[1], v[2], v[3], v[4]))
                } else {
                    None
                }
            })
            .collect()
    }

    #[test]
    fn signed_distance() {
        let pad = Shape::RBox { cx: 0.0, cy: 0.0, hw: 1.0, hh: 0.5, r: 0.0 };
        assert!((pad.sd(2.0, 0.0) - 1.0).abs() < 1e-9);
        assert!((pad.sd(0.0, 0.0) + 0.5).abs() < 1e-9);
        let via = Shape::RBox { cx: 0.0, cy: 0.0, hw: 0.2, hh: 0.2, r: 0.2 };
        assert!((via.sd(0.3, 0.4) - 0.3).abs() < 1e-9);
        let track = Shape::Seg { x1: 0.0, y1: 0.0, x2: 2.0, y2: 0.0, r: 0.1 };
        assert!((track.sd(1.0, 0.5) - 0.4).abs() < 1e-9);
        assert!((track.sd(3.0, 0.0) - 0.9).abs() < 1e-9);
    }

    #[test]
    fn two_pads_get_one_straight_track() {
        let (out, text, wrong) = route("");
        assert!(out.open.is_empty() && wrong.is_empty(), "{wrong:?}");
        let s = segs(&text, "A");
        assert!(!s.is_empty() && s.iter().all(|t| t.0 == "F.Cu"), "{text}");
        assert!(!text.contains("via "), "a straight run needs no via: {text}");
        let len: f64 = s.iter().map(|t| ((t.3 - t.1).powi(2) + (t.4 - t.2).powi(2)).sqrt()).sum();
        assert!((len - 8.0).abs() < 0.3, "length {len}");
    }

    #[test]
    fn a_wall_is_crossed_on_another_layer_with_clearance_kept() {
        // net B runs right across the front layer between the two pads
        let (out, text, wrong) = route("seg 1 2 0 5.0 0.0 5.0 6.0 0.3\n");
        assert!(out.open.is_empty() && wrong.is_empty(), "{wrong:?}");
        assert_eq!(text.lines().filter(|l| l.starts_with("via A ")).count(), 2, "{text}");
        for (layer, x1, y1, x2, y2, w) in segs(&text, "A") {
            if layer == "F.Cu" {
                // wall half width 0.15 + own half width + 0.1 clearance
                let need = 0.15 + w / 2.0 + 0.1 - 1e-6;
                for i in 0..=20 {
                    let t = i as f64 / 20.0;
                    let (x, y) = (x1 + (x2 - x1) * t, y1 + (y2 - y1) * t);
                    assert!((x - 5.0).abs() >= need, "front-layer copper at ({x:.3}, {y:.3}) is too close to the wall");
                }
            }
        }
        for l in text.lines().filter(|l| l.starts_with("via A ")) {
            let x: f64 = l.split_whitespace().nth(2).unwrap().parse().unwrap();
            assert!((x - 5.0).abs() >= 0.15 + 0.225 + 0.1 - 1e-6, "via at x = {x} is too close to the wall");
        }
    }

    #[test]
    fn a_pad_fenced_in_on_every_layer_stays_open_and_is_not_called_done() {
        let mut fence = String::new();
        for layer in 0..3 {
            for (a, b) in [((0.2, 2.2), (1.8, 2.2)), ((1.8, 2.2), (1.8, 3.8)), ((1.8, 3.8), (0.2, 3.8)), ((0.2, 3.8), (0.2, 2.2))] {
                fence += &format!("seg 1 2 {layer} {} {} {} {} 0.2\n", a.0, a.1, b.0, b.1);
            }
        }
        let (out, text, wrong) = route(&fence);
        assert_eq!(out.open.len(), 1);
        assert!(wrong.is_empty(), "{wrong:?}");
        assert!(text.lines().any(|l| l.starts_with("open A ")), "{text}");
        assert!(segs(&text, "A").is_empty(), "{text}");
    }

    #[test]
    fn same_seed_same_board() {
        let wall = "seg 1 2 0 5.0 0.0 5.0 6.0 0.3\n";
        assert_eq!(route(wall).1, route(wall).1);
    }
}
