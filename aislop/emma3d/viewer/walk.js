// Contact shadows and a moving distance reference for the standing v7 rig.
// Keep the travelling clips in the orbit frame even when playback wraps.
import * as pc from '../data/viewer-vendor/playcanvas.min.mjs';

export function walkStage(app, ent, centre) {
  const root = ent.findByName('Emma_skin')?.findByName('root');
  const paws = ['front_paw.R', 'front_paw.L', 'hind_paw.R', 'hind_paw.L'].map(name => ent.findByName(name));
  if (!root || paws.some(paw => !paw)) return null;

  const stage = new pc.Entity('ground');
  app.root.addChild(stage);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const fade = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  fade.addColorStop(0, '#fff');
  fade.addColorStop(0.42, '#ffffff8a');
  fade.addColorStop(1, '#ffffff00');
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new pc.Texture(app.graphicsDevice, { width: 128, height: 128, format: pc.PIXELFORMAT_RGBA8 });
  texture.setSource(canvas);
  const materials = [];
  function patch(width, depth, opacity, shade = 0) {
    const mesh = new pc.Entity();
    const m = new pc.StandardMaterial();
    m.useLighting = false;
    m.diffuse.set(shade, shade, shade);
    m.opacity = opacity;
    m.opacityMap = texture;
    m.opacityMapChannel = 'a';
    m.blendType = pc.BLEND_NORMAL;
    m.depthWrite = false;
    m.update();
    materials.push(m);
    mesh.addComponent('render', { type: 'plane', material: m, castShadows: false });
    mesh.setLocalScale(width, 1, depth);
    stage.addChild(mesh);
    return mesh;
  }

  const contacts = paws.map(() => patch(0.069, 0.095, 0.72));
  const lines = Array.from({ length: 9 }, () => patch(1.45, 0.004, 0.32, 0.42));
  patch(0.62, 0.89, 0.47).setPosition(0, -centre.y, -centre.z);

  function update() {
    const travel = root.getPosition().z - ent.getPosition().z;
    ent.setPosition(-centre.x, -centre.y, -centre.z - travel);
    const dist = window.__clip === 'walk' ? ent.anim.baseLayer.activeStateCurrentTime * 0.334 / 0.9 : travel;
    const spacing = 0.167;
    lines.forEach((line, i) => {
      const z = (i - 4) * spacing - dist % spacing;
      line.setPosition(0, -centre.y, z);
      line.render.material.opacity = Math.max(0, 0.28 * (1 - Math.abs(z) / 0.57));
      line.render.material.update();
    });
    contacts.forEach((shadow, i) => {
      const p = paws[i].getPosition();
      const height = Math.max(0, p.y + centre.y - 0.015);
      shadow.setPosition(p.x, -centre.y + 0.0002, p.z + 0.01);
      shadow.render.material.opacity = 0.78 / (1 + 95 * height);
      shadow.render.material.update();
    });
  }
  app.on('prerender', update);
  return () => {
    app.off('prerender', update);
    stage.destroy();
    materials.forEach(m => m.destroy());
    texture.destroy();
  };
}
