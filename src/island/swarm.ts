// The dots of the page: the mark on the cover, the loaded model while it is
// optimized, and the pieces a texture lives on once the result is up. One
// canvas covers the whole cover and never takes pointers.

import { CLOUD_POINTS } from '../optimizer/cloud';
import type { PointCloud } from '../optimizer/types';
import { createDotPainter } from './dotPainter';
import { kitColor } from './motion';

const CFG = {
  // Dots across the mark's ink; `size` and `float` are tuned for a 5 px step.
  columns: 86,
  baseStep: 5,
  size: 2.1,
  sizeVar: 0.35,
  depth: 0.8,
  float: 0.35,
  parallax: 9,
  radius: 45,
  force: 11,
  stir: 0.32,
  stirRadius: 90,
  clickRadius: 230,
  clickForce: 6,
  waveSpeed: 340,
  stiffness: 0.065,
  damping: 0.72,
  stretch: 0.9,
  emergeMs: 900,
  alpha: 0.92,
} as const;

const MORPH_MS = 780;
const LEAVE_MS = 620;
const SPIN = 0.32; // radians per second while the run lasts
const FOV = 30;

export interface View {
  theta: number;
  phi: number;
  radius: number;
  target: [number, number, number];
  fov: number; // vertical, degrees
  exact?: boolean; // read from the viewer, not predicted
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

type Rgb = [number, number, number];

interface Dot {
  mark: boolean; // false: joined for the model, leaves with it
  hx: number;
  hy: number;
  ox: number;
  oy: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  z: number;
  phase: number;
  delay: number;
  wait: number; // ms before it starts the current move
  s: number;
  r: number;
  g: number;
  b: number;
  a: number;
  point: number;
  tx: number;
  ty: number;
  near: number;
  facing: number;
}

interface Spark {
  ox: number;
  oy: number;
  wait: number;
  s: number;
  point: number;
}

interface Wave {
  x: number;
  y: number;
  t0: number;
  gain: number;
  ringR: number;
}

export interface Swarm {
  read: (from: { image?: HTMLImageElement; x: number; y: number }) => void;
  form: (cloud: PointCloud) => void;
  progress: (fraction: number) => void;
  rest: () => void;
  follow: (view: (() => View | null) | null) => void;
  reveal: () => void;
  sweep: (on: boolean) => void;
  light: (id: string | null, from?: DOMRect) => void;
  carry: (at: { x: number; y: number } | null) => void;
  pulse: (x: number, y: number, gain?: number) => void;
  dispose: () => void;
}

type Mode = 'mark' | 'read' | 'cloud' | 'leave' | 'off';

const ease = (t: number) => {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

interface SwarmHosts {
  cover: HTMLElement;
  canvas: HTMLCanvasElement;
  iconUrl: string;
  first: { theta: number; phi: number }; // where the viewers will open
}

export function mountSwarm({ cover, canvas, iconUrl, first }: SwarmHosts): Swarm | null {
  const painter = createDotPainter(canvas);
  if (!painter) return null;
  const TEXT = kitColor('--ss-text');
  const AMBER = kitColor('--ss-accent');

  const mixed = [0, 0, 0];

  let mode: Mode = 'mark';
  let since = 0; // when the current mode began
  let dots: Dot[] = [];
  let waves: Wave[] = [];
  let cloud: PointCloud | null = null;
  let sparks: Spark[] = [];
  let sparkPoints: Float32Array | null = null;
  let sparkSince = 0;
  let sparkOut = 0;
  let lit: string | null = null;
  let sweeping = false;
  let front = 0; // progress as drawn, eased towards `goal`
  let goal = 0;
  let view: View | null = null;
  let source: (() => View | null) | null = null;
  let joined = 0; // 0 = own turntable, 1 = the viewer's camera
  let k = 1;
  let dpr = 1;
  let raf = 0;
  let last = 0;
  let pace = 8; // running average of the frame time
  let thin = painter.software; // a slow machine draws fewer of the joined dots
  let clock = 0; // stops while the page is stalled, so no move is skipped
  let buildAt = 0;
  let ready = false;
  let onScreen = true;
  let disposed = false;
  let carried: { x: number; y: number } | null = null;
  let carry = 0;
  let scrolled = 0; // px of recent scroll, fading out
  let trail = 0;
  let lastScroll = window.scrollY;
  const mouse = { x: -1e4, y: -1e4, dx: 0, dy: 0 };
  const lean = { x: 0, y: 0 };
  let depths = new Float32Array(0);
  let origin: Box = { left: 0, top: 0, width: 0, height: 0 };

  const rectOf = (el: Element | null): Box | null => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const c = canvas.getBoundingClientRect();
    return { left: r.left - c.left, top: r.top - c.top, width: r.width, height: r.height };
  };

  // Where the model stands: the viewer's stage once it exists; before that,
  // the same area on a wide screen, or the mark's box on a phone.
  function stage(): Box {
    const real = rectOf(cover.querySelector('.cv-stage'));
    if (real) return real;
    const mark = rectOf(cover.querySelector('.cover-mark'));
    const w = canvas.clientWidth;
    if (window.innerWidth <= 760 && mark) {
      const side = w * 0.96;
      return { left: 0, top: mark.top + mark.height / 2 - side / 2, width: w, height: side };
    }
    const band = rectOf(cover.querySelector('.cover-band'));
    return { left: w * 0.44, top: 0, width: w * 0.56, height: band?.top ?? canvas.clientHeight };
  }

  /* ---- The mark ---- */
  const img = new Image();
  let ink: { x: number; y: number; w: number; h: number } | null = null;

  function measureInk() {
    const P = 256;
    const probe = document.createElement('canvas');
    probe.width = probe.height = P;
    const pctx = probe.getContext('2d', { willReadFrequently: true })!;
    pctx.drawImage(img, 0, 0, P, P);
    const d = pctx.getImageData(0, 0, P, P).data;
    let x0 = P, y0 = P, x1 = 0, y1 = 0;
    for (let y = 0; y < P; y++) {
      for (let x = 0; x < P; x++) {
        if (d[(y * P + x) * 4 + 3] <= 128) continue;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
    }
    if (x1 > x0) ink = { x: x0 / P, y: y0 / P, w: (x1 - x0 + 1) / P, h: (y1 - y0 + 1) / P };
  }

  const dot = (x: number, y: number, mark: boolean, [r, g, b]: Rgb | number[]): Dot => ({
    mark,
    hx: x,
    hy: y,
    ox: x,
    oy: y,
    x,
    y,
    vx: 0,
    vy: 0,
    z: Math.random(),
    phase: Math.random() * Math.PI * 2,
    delay: Math.random() * 0.55,
    wait: 0,
    s: 1 - CFG.sizeVar / 2 + Math.random() * CFG.sizeVar,
    r,
    g,
    b,
    a: 0,
    point: -1,
    tx: 0,
    ty: 0,
    near: 0,
    facing: 0,
  });

  function resize() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
    if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
  }

  function markHomes(): { x: number; y: number; rgb: Rgb }[] {
    const box = rectOf(cover.querySelector('.cover-mark'));
    if (!box || !ink) return [];
    const D = Math.floor(Math.min(box.width / ink.w, box.height / ink.h));
    const inkW = Math.ceil(D * ink.w);
    const inkH = Math.ceil(D * ink.h);
    if (inkW < 2 || inkH < 2) return [];
    const ox = box.left + (box.width - inkW) / 2;
    const oy = box.top + (box.height - inkH) / 2;
    const step = inkW / CFG.columns;
    k = step / CFG.baseStep;
    const off = document.createElement('canvas');
    off.width = inkW;
    off.height = inkH;
    const octx = off.getContext('2d', { willReadFrequently: true })!;
    octx.drawImage(img, -ink.x * D, -ink.y * D, D, D);
    const data = octx.getImageData(0, 0, inkW, inkH).data;
    const homes = [];
    for (let y = 0; y < inkH; y += step) {
      for (let x = 0; x < inkW; x += step) {
        const i = (Math.floor(y) * inkW + Math.floor(x)) * 4;
        if (data[i + 3] > 128) homes.push({ x: ox + x, y: oy + y, rgb: [data[i], data[i + 1], data[i + 2]] as Rgb });
      }
    }
    return homes;
  }

  function build() {
    resize();
    if (mode === 'leave' || mode === 'off' || mode === 'cloud') return;
    const homes = markHomes();
    if (homes.length === 0) return;
    if (dots.length === 0 || mode === 'mark') {
      dots = homes.map(({ x, y, rgb }) => dot(x, y, true, rgb));
      buildAt = clock;
    }
  }

  function begin(next: Mode, from?: { x: number; y: number }) {
    mode = next;
    since = clock;
    for (const p of dots) {
      p.ox = p.x;
      p.oy = p.y;
      p.wait = Math.random() * 160 + (from ? Math.min(420, Math.hypot(p.x - from.x, p.y - from.y) * 0.4) : 0);
    }
    sync();
  }

  /* ---- The model's camera ---- */
  function ownView(now: number): View {
    const c = cloud!;
    const age = Math.max(0, now - since) / 1000;
    return {
      theta: first.theta + SPIN * age + lean.x * 0.5,
      phi: first.phi - lean.y * 0.22,
      radius: c.radius / Math.sin(((FOV / 2) * Math.PI) / 180),
      target: c.center,
      fov: FOV,
    };
  }

  function camera(now: number, dt: number): View {
    const own = cloud ? ownView(now) : null;
    const settled = own && cover.querySelector('.cv-stage') ? { ...own, ...first } : null;
    const real = source?.() ?? settled;
    if (!real) return (view = own!);
    if (!view || !own) return (view = real);
    joined = Math.min(1, joined + dt / 700);
    if (joined === 1) return (view = real);
    const t = ease(joined);
    const turn = Math.atan2(Math.sin(real.theta - view.theta), Math.cos(real.theta - view.theta));
    const mix = Math.min(1, t * 0.35);
    return (view = {
      theta: view.theta + turn * mix,
      phi: lerp(view.phi, real.phi, mix),
      radius: lerp(view.radius, real.radius, mix),
      target: [0, 1, 2].map((i) => lerp(view!.target[i], real.target[i], mix)) as View['target'],
      fov: lerp(view.fov, real.fov, mix),
      exact: real.exact,
    });
  }

  function projector(v: View, box: Box) {
    const st = Math.sin(v.theta), ct = Math.cos(v.theta);
    const sp = Math.sin(v.phi), cp = Math.cos(v.phi);
    const portrait = v.exact ? box.height : Math.min(box.height, box.width);
    const f = portrait / 2 / Math.tan(((v.fov / 2) * Math.PI) / 180);
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    const out = { x: 0, y: 0, facing: 0, near: 0 };
    return (c: Float32Array, i: number) => {
      const px = c[i] - v.target[0], py = c[i + 1] - v.target[1], pz = c[i + 2] - v.target[2];
      const along = px * sp * st + py * cp + pz * sp * ct;
      const depth = Math.max(v.radius * 0.05, v.radius - along);
      out.x = cx + ((px * ct - pz * st) * f) / depth;
      out.y = cy - ((-px * cp * st + py * sp - pz * cp * ct) * f) / depth;
      out.facing = c[i + 3] * sp * st + c[i + 4] * cp + c[i + 5] * sp * ct;
      out.near = along / v.radius;
      return out;
    };
  }

  /* ---- Frame ---- */
  function tick(stamp: number) {
    raf = 0;
    if (disposed) return;
    // Without a graphics card the dots compete with the worker: the work goes first.
    if (painter!.software && (mode === 'read' || mode === 'cloud') && stamp - last < 90) {
      raf = requestAnimationFrame(tick);
      return;
    }
    const dt = last ? Math.min(painter!.software ? 100 : 48, Math.max(1, stamp - last)) : 16;
    last = stamp;
    clock += dt;
    pace += (dt - pace) * 0.04;
    if (pace > 30) thin = true;
    const now = clock;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const t = now / 1000;

    const here = mouse.x > -1e3;
    const tx = here ? Math.max(-1, Math.min(1, (mouse.x - w / 2) / (w / 2))) : 0;
    const ty = here ? Math.max(-1, Math.min(1, (mouse.y - h / 2) / (h / 2))) : 0;
    lean.x += (tx - lean.x) * 0.05;
    lean.y += (ty - lean.y) * 0.05;
    front += (goal - front) * Math.min(1, dt / 220);
    carry += ((carried ? 1 : 0) - carry) * Math.min(1, dt / 160);
    scrolled *= 0.86;
    trail += (scrolled - trail) * 0.1;
    mouse.dx *= 0.75;
    mouse.dy *= 0.75;

    waves = waves.filter((wave) => {
      wave.ringR = ((now - wave.t0) / 1000) * CFG.waveSpeed;
      return wave.ringR < CFG.clickRadius + 80;
    });

    // A stalled page (the viewer parsing the model) would otherwise play the
    // springs in slow motion.
    const steps = dt > 26 ? Math.round(dt / 16.7) : 1;
    if (mode !== 'off') drawDots(now, t, dt, steps);
    if (sweeping && cloud && mode === 'off') drawSweep(now, dt);
    if (sparks.length > 0) drawSparks(now, dt);
    if (mode === 'off' && carry > 0.01) drawRing(t);
    painter!.flush(w, h);
    sync();
  }

  function drawDots(now: number, t: number, dt: number, steps: number) {
    const modelled = mode === 'cloud' || mode === 'leave';
    const box = modelled ? stage() : null;
    const project = modelled && cloud ? projector(camera(now, dt), box!) : null;
    const kCloud = modelled ? Math.max(0.62, Math.min(1.7, box!.height / 760)) : 1;
    const band = Math.max(26, CFG.clickRadius * 0.16);
    const frontY = cloud ? lerp(cloud.minY, cloud.maxY, front * 1.08 - 0.04) : 0;
    const spanY = cloud ? Math.max(1e-6, cloud.maxY - cloud.minY) : 1;
    let living = 0;

    // The nearest point per cell hides what is behind it, so the model reads
    // as a solid and not as an X-ray.
    const cell = Math.max(7, (box?.height ?? 0) / 84);
    const across = Math.ceil(canvas.clientWidth / cell) + 1;
    if (project) {
      const cells = across * (Math.ceil(canvas.clientHeight / cell) + 1);
      if (depths.length !== cells) depths = new Float32Array(cells);
      depths.fill(-Infinity);
      for (const p of dots) {
        if (p.point < 0) continue;
        const q = project(cloud!.points, p.point * 6);
        p.tx = q.x;
        p.ty = q.y;
        p.near = q.near;
        p.facing = q.facing;
        const at = Math.floor(q.y / cell) * across + Math.floor(q.x / cell);
        if (q.facing > 0 && q.near > depths[at]) depths[at] = q.near;
      }
    }

    for (const p of dots) {
      if (thin && !p.mark && p.delay > 0.2) continue;
      const zc = p.z - 0.5;
      let gx: number;
      let gy: number;
      let size = CFG.size * k * p.s * (1 + zc * CFG.depth * 1.1);
      let alpha = (1 - (1 - p.z) * CFG.depth * 0.62) * CFG.alpha;
      let amber = 0;
      let own = 1; // how much of its own colour it keeps

      if (project && p.point >= 0) {
        gx = p.tx;
        gy = p.ty;
        const y = (cloud!.points[p.point * 6 + 1] - frontY) / spanY;
        const hidden = p.near < depths[Math.floor(gy / cell) * across + Math.floor(gx / cell)] - 0.05;
        const light = 0.45 + 0.55 * Math.max(0, p.facing);
        const back = hidden || p.facing < 0 ? 0.1 : 1;
        amber = Math.exp(-((y / 0.045) ** 2)) * (goal > 0 || front > 0.01 ? 1 : 0);
        size = (1.1 + 0.6 * p.s) * kCloud * (1 + p.near * 1.6) * (1 + amber * 0.75);
        alpha = back * light * (y > 0 ? 0.62 : 1);
        alpha = Math.min(1, alpha + amber * 0.7 * back);
        own = mode === 'cloud' ? 1 - ease((now - since - p.wait) / MORPH_MS) : 0;
        if (own > 0) alpha = lerp(alpha, 0.8, own);
      } else if (!p.mark) {
        const m = orbitBox();
        const angle = p.phase + t * (0.5 + p.z * 0.5);
        const rr = 1.08 + zc * 0.22;
        gx = m.x + Math.cos(angle) * m.rx * rr;
        gy = m.y + Math.sin(angle) * m.ry * rr;
        size = (0.8 + p.s * 0.5) * k * 1.1;
        alpha *= 0.8;
      } else {
        const amp = CFG.float * k * (2.2 + p.z * 4.5) * (mode === 'read' ? 3 : 1);
        gx = p.hx + Math.sin(t * 0.7 + p.phase) * amp + lean.x * CFG.parallax * k * zc * 2;
        gy = p.hy + Math.cos(t * 0.55 + p.phase * 1.7) * amp + lean.y * CFG.parallax * k * zc * 2 + trail * p.z;
      }

      const moved = ease((now - since - p.wait) / MORPH_MS);
      if (moved < 1 && mode !== 'mark') {
        const swirl = Math.sin(moved * Math.PI) * (18 + p.z * 46);
        gx = lerp(p.ox, gx, moved) + Math.cos(p.phase) * swirl;
        gy = lerp(p.oy, gy, moved) + Math.sin(p.phase) * swirl;
      }

      // A dragged file: a share of the dots leaves to ring it.
      if (carry > 0.01 && p.delay < 0.2) {
        const angle = p.phase + t * 1.6;
        const rr = (66 + p.z * 34) * Math.max(1, k);
        if (carried) held = carried;
        gx = lerp(gx, held.x + Math.cos(angle) * rr, carry);
        gy = lerp(gy, held.y + Math.sin(angle) * rr, carry);
      }

      if (mode === 'leave') {
        const c = (now - since - p.wait) / LEAVE_MS;
        if (c >= 1) continue;
        living++;
        const go = ease(c);
        alpha *= 1 - go;
        size *= 1 + go * 0.8;
        const dx = gx - (box!.left + box!.width / 2);
        const dy = gy - (box!.top + box!.height / 2);
        gx += dx * go * 0.22;
        gy += dy * go * 0.22 - go * 26;
      }

      const stiff = modelled ? 0.2 : CFG.stiffness;
      const damp = modelled ? 0.6 : CFG.damping;
      for (let n = 0; n < steps; n++) {
        const dxm = p.x - mouse.x;
        const dym = p.y - mouse.y;
        const d2 = dxm * dxm + dym * dym;
        if (mode !== 'leave' && d2 < CFG.stirRadius * CFG.stirRadius && d2 > 0.01) {
          const d = Math.sqrt(d2);
          if (d < CFG.radius) {
            const push = (1 - d / CFG.radius) * CFG.force * (0.55 + p.z * 0.9);
            p.vx += (dxm / d) * push;
            p.vy += (dym / d) * push;
          }
          const drag = (1 - d / CFG.stirRadius) * CFG.stir * (0.4 + p.z);
          p.vx += mouse.dx * drag;
          p.vy += mouse.dy * drag;
        }
        for (const wave of waves) {
          const dx = p.x - wave.x;
          const dy = p.y - wave.y;
          const d = Math.hypot(dx, dy);
          if (d < 0.01) continue;
          const fall = (d - wave.ringR) / band;
          const hit = Math.exp(-fall * fall) * (1 - wave.ringR / (CFG.clickRadius + 80));
          if (hit > 0.01) {
            const kick = hit * CFG.clickForce * wave.gain * (0.6 + p.z * 0.8) * 0.35;
            p.vx += (dx / d) * kick;
            p.vy += (dy / d) * kick;
          }
        }
        p.vx = (p.vx + (gx - p.x) * stiff) * damp;
        p.vy = (p.vy + (gy - p.y) * stiff) * damp;
        p.x += p.vx;
        p.y += p.vy;
      }

      let emerge = 1;
      const raw = (now - buildAt) / CFG.emergeMs - p.delay;
      if (p.mark && raw < 0.45) emerge = ease(raw / 0.45);
      if (emerge < 0.02) continue;
      p.a += (alpha - p.a) * Math.min(1, dt / 120);
      const rgb = [p.r, p.g, p.b];
      for (let c = 0; c < 3; c++) mixed[c] = lerp(lerp(TEXT[c], AMBER[c], amber), rgb[c], own);
      const flying = mode !== 'cloud' || moved < 1 ? 1 : 0; // the turntable must not smear them
      paint(p.x, p.y, size * (0.35 + 0.65 * emerge), p.vx * flying, p.vy * flying, mixed, p.a * emerge);
    }
    if (mode === 'leave' && living === 0) {
      mode = 'off';
      dots = dots.filter((p) => p.mark);
    }
  }
  let held = { x: 0, y: 0 };

  function paint(x: number, y: number, size: number, vx: number, vy: number, rgb: ArrayLike<number>, alpha: number) {
    if (alpha < 0.01) return;
    const speed = Math.hypot(vx, vy);
    if (speed > 1.5) painter!.add(x, y, size + Math.min(10, speed * CFG.stretch), size, Math.atan2(vy, vx), rgb, alpha);
    else painter!.add(x, y, size, size, 0, rgb, alpha);
  }

  function orbitBox() {
    const box = rectCache();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2, rx: box.width * 0.5, ry: box.height * 0.62 };
  }
  let cacheAt = 0;
  function rectCache(): Box {
    if (last !== cacheAt) {
      cacheAt = last;
      origin = rectOf(cover.querySelector('.cover-mark')) ?? stage();
    }
    return origin;
  }

  // A later run on the same model: only the working front shows, riding the
  // model that is already on screen.
  function drawSweep(now: number, dt: number) {
    const box = stage();
    const project = projector(camera(now, dt), box);
    const size = Math.max(0.8, Math.min(1.8, box.height / 760)) * 1.5;
    const frontY = lerp(cloud!.minY, cloud!.maxY, front * 1.16 - 0.08);
    const spanY = Math.max(1e-6, cloud!.maxY - cloud!.minY);
    for (let i = 0; i < cloud!.points.length; i += 6) {
      const y = (cloud!.points[i + 1] - frontY) / spanY;
      const glow = Math.exp(-((y / 0.055) ** 2));
      if (glow < 0.04) continue;
      const q = project(cloud!.points, i);
      if (q.facing < 0) continue;
      paint(q.x, q.y, size * (0.6 + glow * 0.5), 0, 0, AMBER, glow * 0.95);
    }
  }

  function drawSparks(now: number, dt: number) {
    if (now - sparkSince > 1200) {
      sparks = [];
      return;
    }
    const box = stage();
    const project = projector(camera(now, dt), box);
    const size = Math.max(0.8, Math.min(1.8, box.height / 760)) * 1.7;
    const out = sparkOut ? 1 - ease((now - sparkOut) / 220) : 1;
    if (out <= 0) {
      sparks = [];
      sparkOut = 0;
      return;
    }
    for (const spark of sparks) {
      const raw = (now - sparkSince - spark.wait) / 520;
      if (raw <= 0) continue;
      const go = ease(raw);
      const q = project(sparkPoints!, spark.point * 6);
      const lift = Math.sin(go * Math.PI) * 60;
      const alpha = 0.95 * (1 - ease((raw - 0.85) / 0.7));
      paint(
        lerp(spark.ox, q.x, go),
        lerp(spark.oy, q.y, go) - lift,
        size * spark.s,
        0,
        0,
        AMBER,
        alpha * out,
      );
    }
  }

  function drawRing(t: number) {
    if (carried) held = carried;
    for (let i = 0; i < 260; i++) {
      const z = (i * 0.618) % 1;
      const angle = i * 2.4 + t * 1.6;
      const rr = 66 + z * 34;
      paint(held.x + Math.cos(angle) * rr, held.y + Math.sin(angle) * rr, 1.2 + z * 1.6, 0, 0, i % 2 ? AMBER : TEXT, carry);
    }
  }

  function sync() {
    const busy = mode !== 'off' || sweeping || sparks.length > 0 || !!carried || carry > 0.01;
    const run = ready && onScreen && !document.hidden && !disposed && busy;
    if (run && raf === 0) raf = requestAnimationFrame(tick);
    if (!run) {
      if (raf !== 0) cancelAnimationFrame(raf);
      raf = 0;
      last = 0;
      if (!busy) painter!.flush(1, 1);
    }
  }

  /* ---- Pointer ---- */
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onMove = (e: PointerEvent) => {
    const p = local(e);
    if (mouse.x > -1e3) {
      mouse.dx = Math.max(-26, Math.min(26, mouse.dx + (p.x - mouse.x) * 0.5));
      mouse.dy = Math.max(-26, Math.min(26, mouse.dy + (p.y - mouse.y) * 0.5));
    }
    mouse.x = p.x;
    mouse.y = p.y;
  };
  const onLeave = () => {
    mouse.x = mouse.y = -1e4;
    mouse.dx = mouse.dy = 0;
  };
  // With no dots on screen the clock stands still: a wave would wait for the next ones.
  const pulse = (x: number, y: number, gain = 1) => {
    if (mode === 'off') return;
    const t0 = clock;
    waves.push(
      { x, y, t0, gain, ringR: 0 },
      { x, y, t0: t0 + 150, gain: gain * 0.45, ringR: 0 },
      { x, y, t0: t0 + 320, gain: gain * 0.2, ringR: 0 },
    );
  };
  const onDown = (e: PointerEvent) => {
    const p = local(e);
    pulse(p.x, p.y);
  };
  const onScroll = () => {
    scrolled = Math.max(-16, Math.min(16, scrolled + (window.scrollY - lastScroll) * 0.12));
    lastScroll = window.scrollY;
  };

  cover.addEventListener('pointermove', onMove);
  cover.addEventListener('pointerleave', onLeave);
  cover.addEventListener('pointerdown', onDown);
  window.addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('visibilitychange', sync);
  const ro = new ResizeObserver(() => {
    if (ink) build();
  });
  ro.observe(canvas);
  const io = new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    sync();
  });
  io.observe(canvas);
  img.onload = () => {
    if (disposed) return;
    measureInk();
    build();
    ready = true;
    sync();
  };
  img.src = iconUrl;

  // The dots an image is made of, at its own place on the page.
  function dissolve(image: HTMLImageElement, count: number): Dot[] {
    const box = rectOf(image)!;
    const w = Math.max(1, Math.round(box.width));
    const h = Math.max(1, Math.round(box.height));
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const octx = off.getContext('2d', { willReadFrequently: true })!;
    octx.drawImage(image, 0, 0, w, h);
    const data = octx.getImageData(0, 0, w, h).data;
    const out: Dot[] = [];
    for (let tries = 0; out.length < count && tries < count * 12; tries++) {
      const x = Math.floor(Math.random() * w);
      const y = Math.floor(Math.random() * h);
      const i = (y * w + x) * 4;
      if (data[i + 3] < 200) continue;
      const fresh = dot(box.left + x, box.top + y, false, [data[i], data[i + 1], data[i + 2]]);
      fresh.a = 1;
      out.push(fresh);
    }
    return out;
  }

  return {
    read({ image, x, y }) {
      const at = local({ clientX: x, clientY: y });
      if (mode !== 'mark') {
        dots = [];
        mode = 'mark';
        build();
      }
      sweeping = false;
      sparks = [];
      waves = [];
      source = null;
      dots = dots.filter((p) => p.mark);
      const room = CLOUD_POINTS - dots.length;
      const extra = image?.complete
        ? dissolve(image, room)
        : Array.from({ length: room }, () => dot(at.x, at.y, false, Math.random() < 0.5 ? TEXT : AMBER));
      dots.push(...extra);
      carried = null;
      pulse(at.x, at.y, 1.4);
      begin('read', at);
    },
    form(next) {
      view = null;
      joined = 0;
      front = goal = 0;
      const total = next.points.length / 6;
      cloud = total > 0 ? next : null;
      if (!cloud) return begin('leave');
      const v = { ...ownView(clock), theta: first.theta };
      const project = projector(v, stage());
      const order = Array.from({ length: total }, (_, i) => i);
      for (let i = total - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      const px = Float32Array.from({ length: total }, (_, i) => project(next.points, i * 6).x);
      const byX = (list: number[]) => list.sort((a, b) => px[a] - px[b]);
      const marks = dots.filter((p) => p.mark).sort((a, b) => a.x - b.x);
      const targets = byX(order.slice(0, marks.length));
      marks.forEach((p, i) => (p.point = targets[Math.min(i, targets.length - 1)] ?? 0));
      dots.filter((p) => !p.mark).forEach((p, i) => (p.point = order[(marks.length + i) % total]));
      begin('cloud');
    },
    progress(fraction) {
      goal = fraction;
      sync();
    },
    rest() {
      cloud = null;
      source = null;
      sweeping = false;
      sparks = [];
      waves = [];
      lit = null;
      goal = front = 0;
      dots = [];
      mode = 'mark';
      build();
      sync();
    },
    follow(next) {
      source = next;
    },
    reveal() {
      if (mode !== 'cloud') return;
      begin('leave');
      const box = stage();
      for (const p of dots) p.wait = Math.max(0, Math.min(1, (p.x - box.left) / box.width)) * 320 + Math.random() * 120;
    },
    sweep(on) {
      sweeping = on;
      if (on) front = goal = 0;
      sync();
    },
    light(id, from) {
      if (id && (id === lit || mode !== 'off')) return;
      const points = id && cloud ? cloud.parts[id] : null;
      if (!points || points.length === 0 || !from) {
        if (sparks.length > 0 && !sparkOut) sparkOut = clock;
        lit = null;
        return;
      }
      const c = canvas.getBoundingClientRect();
      sparkOut = 0;
      sparkPoints = points;
      sparkSince = clock;
      lit = id;
      sparks = Array.from({ length: points.length / 6 }, (_, point) => ({
        ox: from.left - c.left + Math.random() * from.width,
        oy: from.top - c.top + Math.random() * from.height,
        wait: Math.random() * 260,
        s: 0.75 + Math.random() * 0.5,
        point,
      }));
      sync();
    },
    carry(at) {
      carried = at && local({ clientX: at.x, clientY: at.y });
      sync();
    },
    pulse(x, y, gain) {
      const p = local({ clientX: x, clientY: y });
      pulse(p.x, p.y, gain);
    },
    dispose() {
      disposed = true;
      if (raf !== 0) cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('scroll', onScroll);
      cover.removeEventListener('pointermove', onMove);
      cover.removeEventListener('pointerleave', onLeave);
      cover.removeEventListener('pointerdown', onDown);
    },
  };
}
