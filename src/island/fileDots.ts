// The demo file as dots of 0.1 MB. Each step lets go of what it removes: those
// dots drop under their own weight, the figure counts them out one by one, and
// at the end the ones that stay pack together. Springs and gravity run on time,
// not frames, so scrolling back halfway just turns the dots around.

import { DEMO_FILE } from '../components/demoFile';
import { kitColor, still } from './motion';

const COLUMNS = 16;
const ROWS = 7;
const SIDE = 1.5; // room around the grid, in cells
const BELOW = 2;
const WHOLE_MS = 1150; // the full file is seen before anything leaves it

const SPRING = 190;
const DAMPING = 17;
const GRAVITY = 2300;
const PUSH = 2400;

interface Dot {
  part: number;
  stays: boolean;
  slot: number;
  packed: number;
  weight: number;
  here: boolean;
  amber: boolean;
  home: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  scale: number;
  vs: number;
  alpha: number;
  tint: number;
  due: number; // when its next change happens, 0 = none
}

export function mountFileDots(root: HTMLElement) {
  const canvas = root.querySelector('canvas')!;
  const grid = canvas.parentElement!;
  const label = root.querySelector<HTMLElement>('[data-size]')!;
  const ctx = canvas.getContext('2d')!;
  const text = kitColor('--ss-text');
  const accent = kitColor('--ss-accent');
  const calm = still();

  let packed = 0;
  let slot = 0;
  const dots: Dot[] = DEMO_FILE.flatMap(({ from, to }, part) => {
    const total = Math.round(from * 10);
    const kept = Math.min(total, Math.round(to * 10));
    return Array.from({ length: total }, (_, i) => {
      const stays = i < kept;
      const weight = stays ? to / kept : (from - to) / (total - kept);
      const at = slot++;
      return {
        part, stays, weight, slot: at, packed: stays ? packed++ : at, here: false, amber: false, home: at,
        x: 0, y: 0, vx: 0, vy: 0, scale: 0, vs: 0, alpha: 1, tint: 0, due: 0,
      };
    });
  });

  let gap = 0;
  let step = 0;
  let shown = 0; // the step the dots are on
  let entered = false;
  let opened = false;
  let visible = false;
  let raf = 0;
  let last = 0;
  const mouse = { x: -1e4, y: -1e4 };

  const homeX = (d: Dot) => ((d.home % COLUMNS) + 0.28) * gap;
  const homeY = (d: Dot) => (Math.floor(d.home / COLUMNS) + 0.28) * gap;
  const wants = (d: Dot) => {
    const done = d.part < shown;
    return { here: entered && (!done || d.stays), amber: done && d.stays, home: shown === DEMO_FILE.length ? d.packed : d.slot };
  };

  function change(d: Dot) {
    const next = wants(d);
    if (next.here && !d.here) {
      d.home = next.home;
      const back = d.scale > 0;
      d.x = homeX(d);
      d.y = homeY(d) + (back ? gap * 2.2 : 0);
      d.vx = d.vy = 0;
      d.scale = 0;
      d.vs = 5;
      d.alpha = 1;
    } else if (!next.here && d.here) {
      d.vx = (Math.random() - 0.5) * 3.2 * gap;
      d.vy = -(2.4 + Math.random() * 3) * gap;
    } else if (next.home !== d.home) {
      d.vy -= (3 + Math.abs(Math.floor(next.home / COLUMNS) - Math.floor(d.home / COLUMNS)) * 1.6) * gap;
    }
    if (next.amber && !d.amber) d.vs += 7;
    d.here = next.here;
    d.amber = next.amber;
    d.home = next.home;
  }

  function settle() {
    for (const d of dots) {
      change(d);
      d.x = homeX(d);
      d.y = homeY(d);
      d.vx = d.vy = d.vs = d.due = 0;
      d.scale = 1;
      d.alpha = d.here ? 1 : 0;
      d.tint = d.amber ? 1 : 0;
    }
    draw();
  }

  // What leaves goes from the bottom row up; the rest changes in reading order.
  function plan() {
    if (calm) return settle();
    const now = performance.now();
    const changing = dots.filter((d) => {
      const next = wants(d);
      const same = next.here === d.here && next.amber === d.amber && next.home === d.home;
      if (same) d.due = 0;
      return !same;
    });
    const leaving = changing.filter((d) => d.here && !wants(d).here).reverse();
    const beat = Math.min(26, 900 / leaving.length);
    leaving.forEach((d, i) => (d.due = now + 180 + i * beat + Math.random() * 60));
    const others = changing.filter((d) => !leaving.includes(d));
    others.forEach((d, i) => {
      const wave = d.here ? i * 15 : ((d.slot % COLUMNS) + Math.floor(d.slot / COLUMNS) * 1.6) * 24;
      d.due = now + 1 + wave;
    });
    wake();
  }

  function move(h: number, now: number): boolean {
    let busy = false;
    for (const d of dots) {
      if (d.due) {
        busy = true;
        if (now >= d.due) {
          d.due = 0;
          change(d);
        }
      }
      if (d.here) {
        const dx = d.x - mouse.x;
        const dy = d.y - mouse.y;
        const away = Math.hypot(dx, dy) || 1;
        const push = Math.max(0, 1 - away / (gap * 2.4)) * PUSH;
        const ex = homeX(d) - d.x;
        const ey = homeY(d) - d.y;
        const ax = ex * SPRING - d.vx * DAMPING + (dx / away) * push;
        const ay = ey * SPRING - d.vy * DAMPING + (dy / away) * push;
        d.vx += ax * h;
        d.vy += ay * h;
        d.vs += ((1 - d.scale) * 320 - d.vs * 17) * h;
        d.scale += d.vs * h;
        // A dot held aside by the pointer is at rest too: what counts is that nothing pulls on it.
        if (Math.abs(ax) + Math.abs(ay) > 20 || Math.abs(d.vx) + Math.abs(d.vy) > 1 || Math.abs(1 - d.scale) > 0.004) busy = true;
      } else if (d.alpha > 0 && d.scale > 0) {
        d.vy += GRAVITY * h;
        d.alpha = Math.max(0, Math.min(1, 1 - (d.y - (ROWS - 0.6) * gap) / (gap * 1.3)));
        busy = true;
      }
      d.x += d.vx * h;
      d.y += d.vy * h;
      const tint = d.amber ? 1 : 0;
      d.tint += (tint - d.tint) * (1 - Math.exp(-h * 13));
      if (Math.abs(tint - d.tint) > 0.01) busy = true;
    }
    return busy;
  }

  function draw() {
    const ratio = canvas.width / ((COLUMNS + SIDE * 2) * gap);
    ctx.setTransform(ratio, 0, 0, ratio, SIDE * gap * ratio, SIDE * gap * ratio);
    ctx.clearRect(-SIDE * gap, -SIDE * gap, canvas.width / ratio, canvas.height / ratio);
    let mb = 0;
    for (const d of dots) {
      if (d.here) mb += d.weight;
      if (d.scale <= 0.01 || d.alpha <= 0) continue;
      const speed = Math.hypot(d.vx, d.vy);
      const long = 1 + Math.min(0.9, Math.max(0, speed / gap - 6) / 42);
      const r = gap * 0.28 * d.scale;
      ctx.globalAlpha = d.alpha;
      ctx.fillStyle = `rgb(${text.map((c, i) => Math.round(c + (accent[i] - c) * d.tint)).join()})`;
      ctx.beginPath();
      ctx.ellipse(d.x, d.y, r * long, r / Math.sqrt(long), Math.atan2(d.vy, d.vx), 0, Math.PI * 2);
      ctx.fill();
    }
    const shown = mb.toFixed(1);
    if (label.textContent !== shown) label.textContent = shown;
  }

  function frame(now: number) {
    raf = 0;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
    last = now;
    const n = Math.ceil(dt * 240);
    let busy = false;
    for (let i = 0; i < n; i++) busy = move(dt / n, now);
    draw();
    if (visible && busy) raf = requestAnimationFrame(frame);
  }
  function wake() {
    if (raf || !visible || calm) return;
    last = 0;
    raf = requestAnimationFrame(frame);
  }

  new ResizeObserver(() => {
    const next = grid.clientWidth / COLUMNS;
    for (const d of dots) {
      d.x *= next / (gap || next);
      d.y *= next / (gap || next);
    }
    gap = next;
    const ratio = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round((COLUMNS + SIDE * 2) * gap * ratio);
    canvas.height = Math.round((ROWS + SIDE + BELOW) * gap * ratio);
    if (calm) settle();
    else draw();
    wake();
  }).observe(grid);

  new IntersectionObserver(
    ([entry]) => {
      const back = entry.isIntersecting && !visible;
      visible = entry.isIntersecting;
      if (back && entered) plan(); // what fell due out of sight would change all at once
      if (entry.intersectionRatio > 0.45 && !entered) {
        entered = true;
        plan();
        setTimeout(() => {
          opened = true;
          go(step);
        }, calm ? 0 : WHOLE_MS);
      }
      wake();
    },
    { threshold: [0, 0.5] },
  ).observe(grid);

  root.addEventListener('pointermove', (e) => {
    const r = grid.getBoundingClientRect();
    mouse.x = e.clientX - r.left;
    mouse.y = e.clientY - r.top;
    wake();
  });
  root.addEventListener('pointerleave', () => {
    mouse.x = mouse.y = -1e4;
    wake();
  });

  function go(next: number) {
    step = next;
    if (!opened || step === shown) return;
    shown = step;
    plan();
  }
  return go;
}
