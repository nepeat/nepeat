import * as T from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";

const paintNames = new Set(["Paint", "PaintRough", "Exterior", "ExteriorFade"]);
const views = {
    "front-left": [0.90, 0.31, -1.24],
    left: [0, 0.2, -1],
    "rear-left": [-1.5, 0.44, -0.79],
    front: [1, 0.24, 0],
    rear: [-1, 0.24, 0],
    "front-right": [0.90, 0.31, 1.24],
    right: [0, 0.2, 1],
    "rear-right": [-1.1, 0.5, 1],
    overhead: [0.001, 1, 0],
};
function standard(color, metalness = 0.12, roughness = 0.46) {
    return new T.MeshStandardMaterial({ color, metalness, roughness });
}
function hasPaintUvs(geometry) {
    const uv = geometry.getAttribute("uv1"),
        ix = geometry.index;
    if (!uv || !ix) return false;
    for (let n = 0; n < ix.count; n += 3) {
        const [a, b, c] = [ix.getX(n), ix.getX(n + 1), ix.getX(n + 2)];
        const ax = uv.getX(a),
            ay = uv.getY(a);
        const area =
            (uv.getX(b) - ax) * (uv.getY(c) - ay) -
            (uv.getY(b) - ay) * (uv.getX(c) - ax);
        if (Math.abs(area) > 1e-8 && ax >= 0 && ax <= 1 && ay >= 0 && ay <= 1)
            return true;
    }
    return false;
}
function trimColor(name, part) {
    if (/glass|window/i.test(name))
        return /light/i.test(part + name) ? 0x525a61 : 0x242d38;
    if (/light/i.test(name + part))
        return /trunk|rear/i.test(part) ? 0xa02c38 : 0x89999e;
    if (/chrome|aluminum/i.test(name)) return 0x83888c;
    if (/plate/i.test(name)) return 0x3d4044;
    if (/red/i.test(name)) return 0x9b2634;
    return /zero|rubber/i.test(name) ? 0x16181a : 0x303339;
}
// The body asset provides wheel mount transforms only. Add a neutral preview wheel at each mount.
function wheel() {
    const group = new T.Group();
    const tyre = standard(0x1c1d20, 0.03, 0.85),
        alloy = standard(0x525860, 0.48);
    function disc(radius, width, z, material) {
        const mesh = new T.Mesh(
            new T.CylinderGeometry(radius, radius, width, 56),
            material,
        );
        mesh.rotation.x = Math.PI / 2;
        mesh.position.z = z;
        group.add(mesh);
    }
    disc(0.332, 0.205, 0, tyre);
    disc(0.245, 0.21, 0, standard(0x27292b));
    for (const side of [-1, 1]) {
        for (let i = 0; i < 10; i++) {
            const angle = (i * Math.PI) / 5;
            const spoke = new T.Mesh(
                new T.BoxGeometry(0.041, 0.178, 0.014),
                alloy,
            );
            spoke.position.set(
                -0.144 * Math.sin(angle),
                0.144 * Math.cos(angle),
                side * 0.11,
            );
            spoke.rotation.z = angle + 0.14;
            group.add(spoke);
        }
        disc(0.068, 0.012, side * 0.116, alloy);
    }
    return group;
}
export async function studio() {
    const renderer = new T.WebGLRenderer({
        antialias: true,
        preserveDrawingBuffer: true,
    });
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.94;
    renderer.setSize(1040, 600);
    renderer.setClearColor(0xe9e5df);
    document.body.appendChild(renderer.domElement);
    const scene = new T.Scene(),
        camera = new T.PerspectiveCamera(26, 1040 / 600, 0.1, 50);
    const draco = new DRACOLoader().setDecoderPath(
        "/three/examples/jsm/libs/draco/gltf/",
    );
    const gltf = await new GLTFLoader()
        .setDRACOLoader(draco)
        .loadAsync("/model.gltf");
    const root = gltf.scene;
    root.getObjectByName("ROOT").quaternion.identity(); // x = nose, y = up, z = passenger side
    scene.add(root);
    root.updateMatrixWorld(true);
    const loaded = await new T.TextureLoader().loadAsync("/atlas.png");
    const paintCanvas = document.createElement("canvas");
    paintCanvas.width = loaded.image.width;
    paintCanvas.height = loaded.image.height;
    const paintCtx = paintCanvas.getContext("2d");
    paintCtx.fillStyle = "#b8b8b8";
    paintCtx.fillRect(0, 0, paintCanvas.width, paintCanvas.height);
    paintCtx.drawImage(loaded.image, 0, 0);
    loaded.dispose();
    const atlas = new T.CanvasTexture(paintCanvas);
    atlas.flipY = false;
    atlas.channel = 1;
    atlas.colorSpace = T.SRGBColorSpace;
    atlas.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const paint = standard(0xffffff, 0.08, 0.49);
    paint.map = atlas;
    const panels = [];
    const env = new T.PMREMGenerator(renderer).fromScene(
        new RoomEnvironment(),
        0.04,
    );
    scene.environment = env.texture;
    scene.environmentIntensity = 0.25;
    root.traverse((obj) => {
        if (!obj.isMesh) return;
        const mat = obj.material.name,
            part = obj.parent.name || obj.name;
        if (/Ground_Plane/i.test(mat) || /Floor|Plate_/.test(part) || /plate/i.test(mat)) {
            obj.visible = false;
            return;
        }
        if (paintNames.has(mat) && hasPaintUvs(obj.geometry)) {
            panels.push({ obj, part });
            obj.material = paint;
        } else {
            const lens = /glass_lights/i.test(mat);
            obj.material = standard(
                trimColor(mat, part),
                /glass/i.test(mat) ? 0.38 : 0.14,
                /glass/i.test(mat) ? 0.23 : 0.46,
            );
            if (lens) {
                obj.material.transparent = true;
                obj.material.opacity = 0.3;
                obj.material.depthWrite = false;
            }
            if (/lights2/i.test(mat)) {
                const verts = obj.geometry.getAttribute("position");
                const colors = new Float32Array(verts.count * 3),
                    point = new T.Vector3();
                const red = new T.Color(0x9a2634),
                    silver = new T.Color(0xa8b2ba);
                for (let i = 0; i < verts.count; i++) {
                    point
                        .fromBufferAttribute(verts, i)
                        .applyMatrix4(obj.matrixWorld);
                    (point.x < -1 ? red : silver).toArray(colors, i * 3);
                }
                obj.geometry.setAttribute(
                    "color",
                    new T.BufferAttribute(colors, 3),
                );
                obj.material = standard(0xffffff, 0.4, 0.32);
                obj.material.vertexColors = true;
            }
        }
    });
    for (const code of ["LF", "LR", "RF", "RR"])
        root.getObjectByName("Wheel_" + code + "_Spatial").add(wheel());
    scene.add(new T.HemisphereLight(0xfff9ee, 0xd2ced2, 1.23));
    for (const [x, y, z, intensity] of [
        [3, 6, -4, 1.28],
        [-4, 4, 3, 0.78],
        [0, 5, 0, 0.35],
    ]) {
        const light = new T.DirectionalLight(0xffffff, intensity);
        light.position.set(x, y, z);
        scene.add(light);
    }
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext("2d"),
        gradient = ctx.createRadialGradient(64, 64, 12, 64, 64, 64);
    gradient.addColorStop(0, "rgba(44,36,38,.46)");
    gradient.addColorStop(0.66, "rgba(44,36,38,.27)");
    gradient.addColorStop(1, "rgba(44,36,38,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 128, 128);
    const shadow = new T.Mesh(
        new T.PlaneGeometry(6.0, 2.75),
        new T.MeshBasicMaterial({
            map: new T.CanvasTexture(canvas),
            transparent: true,
            depthWrite: false,
        }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = -0.014;
    scene.add(shadow);
    const target = new T.Vector3(0, 0.73, 0);
    const framing = [];
    for (const { obj } of panels) {
        const pos = obj.geometry.getAttribute("position");
        for (let i = 0; i < pos.count; i += 3)
            framing.push(
                new T.Vector3()
                    .fromBufferAttribute(pos, i)
                    .applyMatrix4(obj.matrixWorld),
            );
    }
    for (const x of [-1.375, 1.5])
        for (const z of [-0.84, 0.84]) framing.push(new T.Vector3(x, 0, z));
    // Check the exposed facial features. Fur and ear tips may sit under another portrait.
    function verify(layout) {
        const ray = new T.Raycaster(),
            panelMap = new Map(panels.map((p) => [p.obj, p.part]));
        root.updateMatrixWorld(true);
        return layout.flatMap((d, placement) => {
            const {
                width: w,
                height: h,
                eyes,
                ear_tips_and_nose: features,
            } = d;
            const pixels = ([x, y]) => new T.Vector2(x * (w - 1), y * (h - 1));
            const [l, r] = eyes.map(pixels),
                mid = l.clone().lerp(r, 0.5),
                axis = r.clone().sub(l);
            const scale = d.eye_span / axis.lengthSq();
            const points = [...eyes, d.nose ?? features[2]];
            if (d.tongue) points.push(d.tongue);
            const angle = T.MathUtils.degToRad(d.tilt ?? 0);
            return points.map((pt, index) => {
                const delta = pixels(pt).sub(mid);
                const local = new T.Vector2(delta.dot(axis), axis.cross(delta)).multiplyScalar(scale);
                const { x: u, y: down } = local.rotateAround(new T.Vector2(), angle);
                const origin = new T.Vector3(),
                    inward = new T.Vector3();
                let expected;
                if (d.surface === "hood") {
                    origin.set(d.eye_line + down, 3, -u - d.center);
                    inward.y = -1;
                    expected = "Hood";
                } else if (d.surface === "deck") {
                    origin.set(d.eye_line - down, 3, d.center + u);
                    inward.y = -1;
                    expected = "Trunk";
                } else if (d.surface === "front") {
                    origin.set(4, d.eye_line - down, -d.center - u);
                    inward.x = -1;
                    expected = "Body";
                } else if (d.surface === "rear") {
                    origin.set(-4, d.eye_line - down, d.center + u);
                    inward.x = 1;
                    expected = "Trunk";
                } else {
                    const sign = d.surface === "left" ? -1 : 1;
                    origin.set(
                        d.center + sign * u,
                        d.eye_line - down,
                        sign * 3,
                    );
                    inward.z = -sign;
                    expected =
                        "Door_" +
                        (sign < 0 ? "L" : "R") +
                        (d.center > 0 ? "F" : "R");
                }
                expected = d.panel ?? expected;
                ray.set(origin, inward);
                const hit = ray
                    .intersectObject(root, true)
                    .find((h) => h.object.visible);
                const part = hit && panelMap.get(hit.object);
                // Non-paint trim can share a mesh and material with valid paint triangles.
                const uv = hit?.object.geometry.getAttribute("uv1");
                const face = hit?.face;
                const area = uv && face && ((uv.getX(face.b)-uv.getX(face.a))*(uv.getY(face.c)-uv.getY(face.a))
                    -(uv.getY(face.b)-uv.getY(face.a))*(uv.getX(face.c)-uv.getX(face.a)));
                const paintable = !!part && Math.abs(area)>1e-12 && hit.uv1.x>=0 && hit.uv1.x<=1 && hit.uv1.y>=0 && hit.uv1.y<=1;

                return {
                    placement,
                    photo: d.photo,
                    pose: [d.surface,d.center,d.eye_line,d.eye_span,d.tilt ?? 0,d.tongue ?? null],
                    uv: paintable ? hit.uv1.toArray() : undefined,
                    feature: [
                        "left pupil",
                        "right pupil",
                        "nose",
                        "tongue",
                    ][index],
                    expected,
                    hit: part || hit?.object.name || null,
                    ok: paintable && part === expected,
                };
            });
        });
    }
    function draw(name, capture = true) {
        const dir = new T.Vector3(...views[name]).normalize();
        const distance =
            name === "overhead"
                ? 11.2
                : name === "front" || name === "rear"
                  ? 5.45
                  : 7.55;
        camera.up.set(...(name === "overhead" ? [1, 0, 0] : [0, 1, 0]));
        camera.position.copy(target).addScaledVector(dir, distance);
        camera.lookAt(target);
        camera.zoom = 1;
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld();
        const box = new T.Box2();
        for (const v of framing) {
            const p = v.clone().project(camera);
            box.expandByPoint(new T.Vector2(p.x, p.y));
        }
        const size = box.getSize(new T.Vector2()),
            center = box.getCenter(new T.Vector2());
        camera.zoom = Math.min(1.76 / size.x, 1.66 / size.y);
        camera.updateProjectionMatrix();
        camera.projectionMatrix.elements[8] += center.x * camera.zoom;
        camera.projectionMatrix.elements[9] += center.y * camera.zoom;
        camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
        renderer.render(scene, camera);
        return capture ? renderer.domElement.toDataURL("image/png") : undefined;
    }
    function surface() {
        return panels.map(({ obj, part }) => {
            const g = obj.geometry,
                pos = g.getAttribute("position"),
                uv = g.getAttribute("uv1");
            const vertices = [];
            for (let i = 0; i < pos.count; i++) {
                const p = new T.Vector3()
                    .fromBufferAttribute(pos, i)
                    .applyMatrix4(obj.matrixWorld);
                vertices.push([uv.getX(i), uv.getY(i), p.x, p.y, p.z]);
            }
            return { part, vertices, indices: Array.from(g.index.array) };
        });
    }
    return { views, draw, surface, verify };
}
