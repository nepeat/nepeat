// Offline 3DGS viewer on the PlayCanvas engine (vendored in data/viewer-vendor, see README).
// URL params: manifest=<models.json url> | src=<.ply url>, m=<start index>, up=y|-y|z|-z (file's up axis, default -y: 3DGS/TRELLIS files are y-down) az= el= (degrees) dist= (x radius) spin=1 light=1 shot=1
import * as pc from '../data/viewer-vendor/playcanvas.min.mjs';

import { walkStage } from './walk.js';

const q = new URLSearchParams(location.search);
const msg = document.getElementById('msg');
const canvas = document.getElementById('c');
const src = q.get('src') || '/data/out/final/emma.ply';

const app = new pc.Application(canvas, {
  graphicsDeviceOptions: { antialias: true, alpha: false, preserveDrawingBuffer: true },
});
app.setCanvasFillMode(pc.FILLMODE_FILL_WINDOW);
app.setCanvasResolution(pc.RESOLUTION_AUTO);
window.addEventListener('resize', () => app.resizeCanvas());

const cam = new pc.Entity('cam');
cam.addComponent('camera', { clearColor: new pc.Color(0.106, 0.106, 0.122), fov: 40,
  // GAMMA_SRGB on purpose: with GAMMA_NONE the engine's gsplat shader decodes the (sRGB) splat colours to linear and
  // never re-encodes them, so everything came out ~x^2.2 darker than gsplat/3DGS renders. With sRGB output and no tone
  // mapping the splat colours pass through unchanged (checked against gsplat, research/refine-results.md).
  gammaCorrection: pc.GAMMA_SRGB, toneMapping: pc.TONEMAP_NONE });
app.root.addChild(cam);
// meshes (GLB): ambient + one soft key that follows the camera; fill the shadow side of the coat. Splats are unlit.
app.scene.ambientLight = new pc.Color(0.59, 0.59, 0.59);
const key = new pc.Entity('key');
key.addComponent('light', { type: 'directional', color: new pc.Color(1, 1, 1), intensity: 0.6, castShadows: false });
key.setLocalEulerAngles(54, -25, 0);   // directional light travels along its local -Y
cam.addChild(key);

// rotate the file's up axis onto +Y (PlayCanvas is y-up)
const UP = { 'y': [0, 0, 0], '-y': [0, 0, 180], 'z': [-90, 0, 0], '-z': [90, 0, 0] };
const holder = new pc.Entity('holder');
holder.setEulerAngles(...(UP[q.get('up') || '-y'] || UP.y));
app.root.addChild(holder);

const DEFAULT_AZ = 90, DEFAULT_EL = 30;   // az 90 = her side (check against screenshots); 30 degrees above horizontal
const view = { az: DEFAULT_AZ, el: DEFAULT_EL, dist: 3, radius: 1, tx: 0, ty: 0, tz: 0 };
let home = null, spin = q.get('spin') === '1';

function place() {
  const a = view.az * Math.PI / 180, e = view.el * Math.PI / 180;
  cam.setPosition(view.tx + view.dist * Math.cos(e) * Math.sin(a), view.ty + view.dist * Math.sin(e),
                  view.tz + view.dist * Math.cos(e) * Math.cos(a));
  cam.lookAt(view.tx, view.ty, view.tz);
  cam.camera.nearClip = Math.max(view.dist * 0.01, 1e-3);
  cam.camera.farClip = view.dist * 100;
}

function setBg(light) {
  document.body.classList.toggle('light', light);
  const c = light ? 0.914 : 0.106; cam.camera.clearColor = new pc.Color(c, c, light ? 0.925 : 0.122);
}
setBg(q.get('light') === '1');
document.getElementById('bg').onclick = () => setBg(!document.body.classList.contains('light'));
const spinBtn = document.getElementById('spin');
spinBtn.classList.toggle('on', spin);
spinBtn.onclick = () => { spin = !spin; spinBtn.classList.toggle('on', spin); };
document.getElementById('reset').onclick = () => home && Object.assign(view, home);

// orbit / pan / zoom: mouse (left orbit, right or shift-left pan, wheel zoom) and touch (1 finger orbit, 2 fingers pinch + pan)
const ptrs = new Map();
let last = null;
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, e); last = null; });
const up = e => { ptrs.delete(e.pointerId); last = null; };
canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
function pan(dx, dy) {
  const s = 2 * view.dist * Math.tan(cam.camera.fov * Math.PI / 360) / canvas.clientHeight;
  const r = cam.right, u = cam.up;
  view.tx += (-r.x * dx + u.x * dy) * s; view.ty += (-r.y * dx + u.y * dy) * s; view.tz += (-r.z * dx + u.z * dy) * s;
}
const zoom = f => { view.dist = Math.min(Math.max(view.dist * f, view.radius * 0.2), view.radius * 30); };
canvas.addEventListener('pointermove', e => {
  if (!ptrs.has(e.pointerId)) return;
  const prev = ptrs.get(e.pointerId); ptrs.set(e.pointerId, e);
  if (ptrs.size === 1) {
    const dx = e.clientX - prev.clientX, dy = e.clientY - prev.clientY;
    if (e.buttons & 2 || e.shiftKey) pan(dx, dy);
    else { view.az -= dx * 0.4; view.el = Math.min(Math.max(view.el + dy * 0.4, -89), 89); }
  } else if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()];
    const pa = ptrs.get(e.pointerId === a.pointerId ? b.pointerId : a.pointerId);
    const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const mx = (a.clientX + b.clientX) / 2, my = (a.clientY + b.clientY) / 2;
    if (last) { zoom(last.d / d); pan(mx - last.mx, my - last.my); }
    last = { d, mx, my };
  }
});
canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.001)); }, { passive: false });

// ---- models: ?manifest=<json url> (entries {label,file,note}, file relative to the manifest) or ?src=<ply> ----
const txt = document.getElementById('txt'), pick = document.getElementById('pick'), note = document.getElementById('note');
const say = s => { txt.textContent = s; };
let models = [], idx = -1, cur = null, token = 0, frames = 0, frame = null; const frames_ = {};

async function loadList() {
  if (!q.get('manifest')) return [{ label: src.split('/').pop(), file: src, note: '' }];
  const url = new URL(q.get('manifest'), location.href);
  const list = await (await fetch(url)).json();
  return (list.models ?? list).map(m => typeof m === 'string' ? { file: m } : m)
    .map(m => ({ clip: m.clip, label: m.label ?? m.file.split('/').pop().replace(/\.(ply|glb)$/, ''), note: m.note ?? '', file: new URL(m.file, url).pathname }));
}

const isGlb = m => /\.glb$/i.test(m.file);
const DEFAULTS = { ply: { az: DEFAULT_AZ, el: DEFAULT_EL }, glb: { az: 54, el: 10 } };  // leave the tail and all four legs in view
const clipBar = document.getElementById('clips');

// ---- GLB: skinned mesh + named animation clips (single-frame clips are poses, longer ones loop) ----
function glbBounds(ent) {
  const box = new pc.BoundingBox(); let first = true;
  for (const r of ent.findComponents('render')) for (const mi of r.meshInstances) {
    const bb = mi.aabb;
    if (first) { box.copy(bb); first = false; } else box.add(bb);
  }
  return { c: box.center.clone(), radius: Math.max(box.halfExtents.length() * 1.3, 1e-3) };  // x1.3: the rest-pose box is smaller than e.g. the alert pose (raised tail)
}
function setupClips(ent, container, initialClip) {
  const rest = [];
  ent.forEach(n => rest.push([n, n.getLocalPosition().clone(), n.getLocalRotation().clone(), n.getLocalScale().clone()]));
  ent.addComponent('anim', { activate: true });
  ent.anim.loadStateGraph({ layers: [{ name: 'base', states: [{ name: 'START' }, { name: 'clip', speed: 1, loop: true }], transitions: [] }], parameters: {} });
  const layer = ent.anim.baseLayer;
  const stop = () => { layer.transition('START', 0); ent.anim.playing = false; rest.forEach(([n, p, r, s]) => { n.setLocalPosition(p); n.setLocalRotation(r); n.setLocalScale(s); }); };
  const play = a => { stop(); layer.assignAnimation('clip', a.resource); ent.anim.playing = true; layer.transition('clip', 0); };
  const mk = (label, fn) => {
    const b = document.createElement('button'); b.textContent = label;
    b.onclick = () => { [...clipBar.children].forEach(c => c.classList.toggle('on', c === b)); fn(); window.__clip = label; };
    clipBar.appendChild(b); return b;
  };
  const restButton = mk('rest', stop);
  let initial = restButton;
  for (const a of container.resource.animations) {
    const name = a.resource.name || a.name;
    const button = mk(name, () => play(a));
    if (name === initialClip) initial = button;
  }
  initial.click();
}

// load model i lazily, swap it in (camera, background, spin untouched), then unload the previous one
async function select(i) {
  i = (i + models.length) % models.length;
  const my = ++token, m = models[i], glb = isGlb(m);
  idx = i; note.textContent = m.note;
  [...pick.children].forEach((b, k) => b.classList.toggle('on', k === i));
  document.body.classList.add('busy'); say('loading ' + m.label + '...');
  const asset = new pc.Asset(m.label, glb ? 'container' : 'gsplat', { url: m.file });
  app.assets.add(asset);
  const ok = await new Promise(res => {
    asset.once('load', () => res(true));
    asset.once('error', err => { window.__viewerError = String(err); res(false); });
    app.assets.load(asset);
  });
  const drop = a => { a.unload(); app.assets.remove(a); };
  if (my !== token) return drop(asset);                    // a newer selection superseded this one
  document.body.classList.remove('busy');
  if (!ok) return drop(asset), say('failed to load ' + m.file);
  holder.setEulerAngles(...(glb ? UP.y : UP[q.get('up') || '-y'] || UP.y));  // glTF is y-up on disk
  const ent = glb ? asset.resource.instantiateRenderEntity({}) : new pc.Entity('splat');
  if (!glb) ent.addComponent('gsplat', { asset });
  holder.addChild(ent);
  // the first model of each kind fixes its frame (centre + radius): variants share one pose frame, so the view stays put
  const kind = glb ? 'glb' : 'ply';
  if (!frames_[kind]) {
    if (glb) ent.setLocalPosition(0, 0, 0);
    const bb = glb ? glbBounds(ent) : (() => { const x = asset.resource.aabb ?? asset.resource.gsplatData?.calcAabb?.(new pc.BoundingBox()); return { c: x.center.clone(), radius: Math.max(x.halfExtents.length(), 1e-3) }; })();
    frames_[kind] = bb;
    if (!frame) {                                          // very first model: initial camera
      Object.assign(view, { dist: bb.radius * (glb ? 2.45 : 2.6), tx: 0, ty: 0, tz: 0, ...DEFAULTS[kind] });
      if (glb && ent.findByName('blade.L')) Object.assign(view, { az: -53, el: 10, dist: bb.radius * 2.22 });
      view.radius = bb.radius; home = { ...view };
      if (q.has('az')) view.az = +q.get('az');
      if (q.has('el')) view.el = +q.get('el');
      if (q.has('dist')) view.dist = view.radius * +q.get('dist');
    }
  }
  const fr = frames_[kind];
  if (frame && frame !== fr) { const s = fr.radius / view.radius; view.dist *= s; view.tx *= s; view.ty *= s; view.tz *= s; view.radius = fr.radius; if (home) home.dist *= s; }
  frame = fr;
  ent.setLocalPosition(-frame.c.x, -frame.c.y, -frame.c.z);
  if (cur) { cur.releaseStage?.(); cur.ent.destroy(); drop(cur.asset); }
  cur = { ent, asset };
  clipBar.replaceChildren();
  if (glb) setupClips(ent, asset, q.get('clip') || m.clip);
  if (glb && ent.findByName('blade.L')) cur.releaseStage = walkStage(app, ent, frame.c);
  const n = glb ? 'GLB, ' + asset.resource.animations.length + ' clips' : (asset.resource.numSplats ?? asset.resource.gsplatData?.numSplats ?? '?') + ' splats, SH bands ' + (asset.resource.gsplatData?.shBands ?? asset.resource.shBands ?? '?');
  say(m.label + ': ' + n + ' (' + (i + 1) + '/' + models.length + ') - drag: orbit, right-drag: pan, wheel: zoom, arrows/1-9: model');
  const u = new URL(location.href); u.searchParams.set('m', i); history.replaceState(null, '', u);
  frames = 0; window.__viewerReady = 0; window.__loaded = i;
}

models = await loadList();
if (models.length > 1) models.forEach((m, k) => {
  const b = document.createElement('button');
  b.textContent = (k + 1) + ' ' + m.label; b.title = m.file; b.onclick = () => select(k);
  pick.appendChild(b);
});
window.addEventListener('keydown', e => {
  if (e.key === 'ArrowRight') select(idx + 1);
  else if (e.key === 'ArrowLeft') select(idx - 1);
  else if (/^[1-9]$/.test(e.key) && +e.key <= models.length) select(+e.key - 1);
});
window.__select = select;
select(Math.min(+(q.get('m') ?? 0), models.length - 1));

app.on('update', dt => {
  if (spin) view.az += dt * 12;
  place();
  if (window.__viewerReady === 0 && ++frames > 3) window.__viewerReady = 1;
});
window.__view = view;
window.__setLight = setBg;
window.__setView = (az, el, dist) => { view.az = az; view.el = el; if (dist) view.dist = view.radius * dist; spin = false; };
app.start();
