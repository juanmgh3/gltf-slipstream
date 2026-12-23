import { useEffect, useRef, useState } from 'preact/hooks';

export const COUNT_MS = 850;

// A kit colour as numbers, for the canvases.
export function kitColor(name: string): [number, number, number] {
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const hex = Number.parseInt(String(ctx.fillStyle).slice(1), 16);
  return [hex >> 16, (hex >> 8) & 255, hex & 255];
}

export const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Runs `draw` with 0..1 over `ms` and returns its cancel. A stalled page
// pauses it instead of skipping it.
export function play(ms: number, draw: (t: number) => void): () => void {
  let at = 0;
  let last = 0;
  let raf = requestAnimationFrame(function step(now) {
    at += last ? Math.min(48, now - last) : 0;
    last = now;
    draw(Math.min(1, at / ms));
    if (at < ms) raf = requestAnimationFrame(step);
  });
  return () => cancelAnimationFrame(raf);
}

// Resolves once the page draws smoothly again, or after `limit` ms.
export function calm(limit: number): Promise<void> {
  return new Promise((resolve) => {
    const start = performance.now();
    let last = start;
    let good = 0;
    requestAnimationFrame(function step(now) {
      good = now - last < 40 ? good + 1 : 0;
      last = now;
      if (good >= 3 || now - start > limit) resolve();
      else requestAnimationFrame(step);
    });
  });
}

// Glides from the last value to `target`; the first glide starts at `start`.
export function useGlide(target: number, start: number, ms: number): number {
  const current = useRef(start);
  const [value, setValue] = useState(start);
  useEffect(() => {
    const from = current.current;
    if (from === target) return;
    const set = (next: number) => {
      current.current = next;
      setValue(next);
    };
    if (still()) return set(target);
    return play(ms, (t) => set(t === 1 ? target : from + (target - from) * (1 - (1 - t) ** 3)));
  }, [target]);
  return value;
}

// The amber dots of the meter are the download: they jump into the button.
export function pourInto(button: HTMLElement) {
  if (still()) return;
  const goal = button.getBoundingClientRect();
  const dots = [...(button.closest('.rs-col')?.querySelectorAll<HTMLElement>('.dots-result .dot.is-on') ?? [])];
  const gap = Math.min(14, 420 / dots.length);
  dots.forEach((dot, i) => {
    const r = dot.getBoundingClientRect();
    const x = goal.left + goal.width * (0.25 + 0.5 * ((i * 0.618) % 1)) - (r.left + r.width / 2);
    const y = goal.top + goal.height / 2 - (r.top + r.height / 2);
    dot.animate(
      [
        { translate: '0 0', scale: 1, easing: 'cubic-bezier(.5,-.35,.8,.6)' },
        { translate: `${x}px ${y}px`, scale: 0.7, offset: 0.62 },
        { translate: `${x}px ${y}px`, scale: 0, offset: 0.68, easing: 'steps(1)' },
        { translate: '0 0', scale: 0, offset: 0.8, easing: 'cubic-bezier(.2,1.4,.4,1)' },
        { translate: '0 0', scale: 1 },
      ],
      { duration: 900, delay: i * gap, fill: 'backwards' },
    );
  });
  button.animate([{ scale: 1 }, { scale: 1.05 }, { scale: 1 }], { duration: 320, delay: 560 + dots.length * gap * 0.5, easing: 'ease-out' });
}
