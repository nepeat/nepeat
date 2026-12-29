export const looks = { 'Plain blur': 6, Paws: 8, Stardust: 6, Twinkle: 8, Fog: 7, Glitter: 7 };
export type Look = keyof typeof looks;
export const levels: Record<Look, number> = { 'Plain blur': 0, Paws: 5, Stardust: 10, Twinkle: 15, Fog: 20, Glitter: 25 };
export const names = Object.keys(looks) as Look[];
export type Appearance = { look: Look; amount: number; speed: number; blur: number; back: number };
export const standard: Appearance = { look: 'Plain blur', amount: 100, speed: 100, blur: 6, back: 4 };

type Bit = { x: number; y: number; angle: number; speed: number; size: number; life: number; age: number; color: number; push: number };
type Film = {
  canvas: HTMLCanvasElement; settings: Appearance; dirty: boolean; still: boolean; paper: boolean;
  w: number; h: number; t: number; bits: Bit[]; x: number; y: number; opening: number;
};
const pad = 14, turn = 2 * Math.PI;
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const ink = '#1d2426', light = '#edf1f1';
type Brush = CanvasRenderingContext2D;

function paw(g: Brush, x: number, y: number, size: number, angle: number) {
  g.save();
  g.translate(x, y);
  g.rotate(Math.PI / 2 + angle);
  g.beginPath();
  g.ellipse(0, size * .35, size * .78, size * .62, 0, 0, turn);
  for (const [u, v] of [[-.95, -.35], [-.36, -.95], [.36, -.95], [.95, -.35]] as const) {
    g.moveTo((u + .28) * size, v * size);
    g.ellipse(u * size, v * size, size * .28, size * .38, 0, 0, turn);
  }
  g.fill();
  g.restore();
}

function paint(c: Film, dt: number, motion: boolean) {
  const { canvas, settings: { look, amount, speed }, w, h } = c;
  const g = canvas.getContext('2d')!;
  g.clearRect(-pad, -pad, w + 2 * pad, h + 2 * pad);
  if (!w || !h) return;
  const elapsed = performance.now() - c.opening;
  const p = c.opening ? motion ? Math.min(1, elapsed / 420) : 1 : 0;
  if (p === 1) return;
  dt *= speed / 100;
  c.t += dt;
  const paper = c.paper || !(document.documentElement.dataset.theme === 'dark' ||
    !document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
  const color = paper ? ink : light;
  g.fillStyle = color;
  function push(x: number, y: number, distance: number) {
    if (!p) return [x, y] as const;
    const dx = x - c.x, dy = y - c.y, d = p * distance / (Math.hypot(dx, dy) || 1);
    return [x + dx * d, y + dy * d] as const;
  }
  const paws = look === 'Paws', fog = look === 'Fog', stars = look === 'Twinkle', glitter = look === 'Glitter';
  if (paws || stars || glitter) {
    g.globalAlpha = (stars ? .13 : .1) * (1 - p);
    g.beginPath();
    g.roundRect(-2, 0, w + 4, h, 5);
    g.fill();
  }
  if (paws) {
    const size = Math.min(h * .2, 5.2), step = size * 3.4, stay = 2.6;
    const pace = 3.2 * Math.sqrt(Math.max(.4, amount / 100));
    const now = c.t % (Math.ceil(w / step + 2) / pace + stay * .5);
    for (let i = 0; i * step + step * .3 < w - size * .6; i++) {
      const age = now - i / pace;
      if (age < 0 || age > stay) continue;
      const [x, y] = push(i * step + step * .3, h * (i % 2 ? .3 : .72), 24 + i * 37 % 7 * 4);
      g.globalAlpha = (1 - p) * Math.min(1, age * 9) * Math.min(1, (stay - age) * 1.1) * .85;
      paw(g, x, y, size, i % 2 ? .12 : -.12);
    }
  }
  const count = fog ? Math.max(7, w / 6) : stars ? Math.max(4, w * h / 150) : w * h / (glitter ? 17 : paws ? 55 : 9.5);
  const n = Math.min(1000, Math.round(count * amount / 100));
  for (let i = 0; i < n; i++) {
    let b = c.bits[i];
    if (!b || (b.age += dt) > b.life) {
      const life = fog ? rand(3, 6) : rand(.7, 2.2);
      b = c.bits[i] = {
        x: rand(0, w), y: fog ? h * rand(.32, .68) : rand(0, h), angle: rand(0, turn),
        speed: stars || fog ? rand(-3, 3) : rand(1, 5),
        size: stars ? rand(2.4, 6.4) : fog ? Math.min(rand(.5, .82) * h, pad + h * .28) : glitter ? rand(.8, 2) : rand(.45, 1.05),
        age: b ? 0 : rand(0, life), life, color: Math.random(), push: rand(16, 48),
      };
    }
    const life = Math.sin(Math.PI * b.age / b.life);
    if (stars || fog) b.x += b.speed * dt;
    else if (glitter) { b.y += b.speed * dt; b.angle += dt * 2; }
    else if (!paws) { b.x += Math.cos(b.angle) * b.speed * dt; b.y += Math.sin(b.angle) * b.speed * dt; }
    const [x, y] = push(b.x, b.y, b.push);
    const s = b.size;
    g.globalAlpha = life * (1 - p);
    if (stars) {
      g.fillStyle = b.color < .55 ? paper ? '#e2a700' : '#ffd21f' : color;
      g.beginPath();
      for (let j = 0; j < 8; j++) {
        const angle = b.angle * .08 + j * turn / 8, r = s * life * (1 + p * .8) * (j % 2 ? .26 : 1);
        g.lineTo(x + Math.cos(angle) * r, y + Math.sin(angle) * r);
      }
      g.fill();
    } else if (fog) {
      const haze = g.createRadialGradient(x, y, 0, x, y, s);
      haze.addColorStop(0, paper ? '#78868c9e' : '#b0c0c69e');
      haze.addColorStop(1, 'transparent');
      g.fillStyle = haze;
      g.fillRect(x - s, y - s, 2 * s, 2 * s);
    } else if (glitter) {
      const beam = (c.t * 70) % (w + 130) - 45, lit = Math.max(0, 1 - Math.abs(x - y * .5 - beam) / 26);
      g.globalAlpha = (1 - p) * Math.min(1, life * .75 + lit);
      g.fillStyle = `hsl(${b.color * 360} 85% ${(paper ? 48 : 68) + lit * 24}%)`;
      const r = s * (1 + lit * .7), k = Math.abs(Math.cos(b.angle)) * .7 + .3;
      g.beginPath();
      g.moveTo(x, y - r); g.lineTo(x + r * k, y); g.lineTo(x, y + r); g.lineTo(x - r * k, y);
      g.fill();
    } else g.fillRect(x - s, y - s, 2 * s, 2 * s);
  }
}

const films = new Map<Element, Film>();
const visible = new Set<Film>();
let observer: IntersectionObserver, resize: ResizeObserver, frame = 0, last = 0;

function wake() {
  if (!frame && visible.size && !document.hidden) frame = requestAnimationFrame(draw);
}

function draw(now: number) {
  frame = 0;
  if (now - last < 36) return wake();
  const dt = Math.min((now - last) / 1000, .06);
  last = now;
  const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const dialog = document.querySelector('dialog[open]');
  let moving = false;
  for (const film of visible) {
    if (dialog ? !film.canvas.closest('dialog') : film.canvas.closest('[inert]')) continue;
    const animate = motion && !film.still;
    if (!animate && !film.dirty) continue;
    paint(film, animate ? dt : 0, motion);
    film.dirty = false;
    moving ||= animate && (!film.opening || now - film.opening < 420);
  }
  if (moving) wake();
}

export function animate(canvas: HTMLCanvasElement, settings: Appearance, still: boolean, paper: boolean) {
  if (!observer) {
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const film = films.get(entry.target);
        if (film) {
          if (entry.isIntersecting) visible.add(film);
          else visible.delete(film);
        }
      }
      wake();
    });
    resize = new ResizeObserver(entries => {
      for (const { target, contentRect: { width, height } } of entries) {
        const film = films.get(target);
        if (!film) continue;
        const scale = Math.min(devicePixelRatio, 2);
        film.w = width;
        film.h = height;
        film.bits = [];
        film.canvas.width = (width + pad * 2) * scale;
        film.canvas.height = (height + pad * 2) * scale;
        film.canvas.getContext('2d')!.setTransform(scale, 0, 0, scale, pad * scale, pad * scale);
        film.dirty = true;
      }
      wake();
    });
    document.addEventListener('visibilitychange', wake);
    new MutationObserver(wake).observe(document.body, { subtree: true, attributeFilter: ['inert', 'open'] });
    matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', wake);
  }
  const slot = canvas.parentElement!;
  const film: Film = { canvas, settings, paper, still, dirty: true, w: 0, h: 0, x: 0, y: 0, t: 1.4, bits: [], opening: 0 };
  films.set(slot, film);
  observer.observe(slot);
  resize.observe(slot);
  return () => {
    observer.unobserve(slot);
    resize.unobserve(slot);
    films.delete(slot);
    visible.delete(film);
    wake();
  };
}

export function scatter(slot: HTMLElement, open: boolean, x?: number, y?: number) {
  const film = films.get(slot);
  if (!film) return;
  film.x = x ?? film.w / 2;
  film.y = y ?? film.h / 2;
  film.opening = open ? performance.now() : 0;
  film.dirty = true;
  wake();
}
