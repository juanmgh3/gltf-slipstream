// Before/after 3D compare: two transparent model-viewers filling one stage,
// split at the divider with CSS masks. The OPTIMIZED viewer is the only
// interaction target and spans the whole stage — a mask keeps hit testing, so
// its masked-out left half still orbits; the ORIGINAL viewer ignores pointers
// and mirrors the master camera one-directionally. Re-rendering the optimized
// GLB in model-viewer IS the correctness check. A new result swaps only the
// optimized src; the original never reloads, and model-viewer keeps the
// user's camera across the swap (measured).
// model-viewer is imported dynamically — it registers a custom element and
// pulls its own three.js, none of which the load path should pay for. Its
// DRACO decoder is self-hosted under /mv-draco/ (postinstall) — never
// Google's CDN.

import type { ModelViewerElement } from '@google/model-viewer';
import { calm, COUNT_MS, kitColor, play, still } from './motion';
import type { Swarm, View } from './swarm';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';

interface CompareViewerProps {
  original: File;
  optimizedUrl: string;
  swarm: Swarm | null;
  lit: { index: number; name: string }[] | null;
}

// Three-quarter view: a model seen dead ahead reads flat. The radius stays
// automatic so any shape fits the stage.
const FIRST_ORBIT = '35deg 75deg auto';

const MIN = 5;
const MAX = 95;
const STEP = 2;
const clamp = (value: number) => Math.min(MAX, Math.max(MIN, value));

type Camera = [orbit: string, target: string, fov: string];

function readCamera(viewer: ModelViewerElement): Camera {
  const orbit = viewer.getCameraOrbit();
  const target = viewer.getCameraTarget();
  return [
    `${orbit.theta}rad ${orbit.phi}rad ${orbit.radius}m`,
    `${target.x}m ${target.y}m ${target.z}m`,
    `${viewer.getFieldOfView()}deg`,
  ];
}

function writeCamera(viewer: ModelViewerElement, [orbit, target, fov]: Camera) {
  viewer.cameraOrbit = orbit;
  viewer.cameraTarget = target;
  viewer.fieldOfView = fov;
  viewer.jumpCameraToGoal();
}

function currentView(viewer: ModelViewerElement): View {
  const { theta, phi, radius } = viewer.getCameraOrbit();
  const { x, y, z } = viewer.getCameraTarget();
  return { theta, phi, radius, target: [x, y, z], fov: viewer.getFieldOfView(), exact: true };
}

const INTRO_FROM = 100;
const INTRO_MS = 1300;

export function CompareViewer({ original, optimizedUrl, swarm, lit }: CompareViewerProps) {
  // Both models are ready: the dots give way to them and the divider sweeps in.
  const [open, setOpen] = useState(!swarm);
  const [dragging, setDragging] = useState(false);
  const [ready, setReady] = useState(false);
  const [loads, setLoads] = useState(0); // a run swaps the optimized model
  const [wipe, setWipe] = useState(50);
  const drawn = useRef(swarm ? INTRO_FROM : 50);
  const stageRef = useRef<HTMLElement>(null);
  const masterRef = useRef<HTMLElement>(null);
  const mirrorRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let cancelled = false;
    // model-viewer's element constructor reads `self.ModelViewerElement` — the
    // global config object, NOT the imported class — and resets the decoder
    // location from it with a gstatic fallback (lib/features/loading.js), so a
    // static set on the class is silently overwritten. Configure the global.
    const configHost = self as { ModelViewerElement?: { dracoDecoderLocation?: string } };
    configHost.ModelViewerElement = {
      ...configHost.ModelViewerElement,
      dracoDecoderLocation: new URL('/mv-draco/', location.origin).href,
    };
    // Parsing two models stalls the page: let the numbers and the dots land first.
    const landed = new Promise((resolve) => setTimeout(resolve, swarm ? COUNT_MS : 0));
    void Promise.all([import('@google/model-viewer'), landed]).then(([{ ModelViewerElement }]) => {
      // On a slow machine model-viewer draws a moving scene at a lower
      // resolution, and it does so per viewer: the original ends up blurrier
      // than the optimized one, which would falsify the comparison.
      ModelViewerElement.minimumRenderScale = 1;
      if (!cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const originalUrl = useMemo(() => URL.createObjectURL(original), [original]);
  useEffect(() => () => URL.revokeObjectURL(originalUrl), [originalUrl]);

  // One-directional camera mirroring: master (OPTIMIZED) → overlay (ORIGINAL).
  // No feedback-loop guard is needed because the overlay never emits back.
  // camera-change alone is NOT enough: wheel zoom stops emitting before the
  // master's eased interpolation settles, leaving the mirror ~1m of radius
  // behind (measured). So each event kicks a rAF loop that keeps copying until
  // the master has been still for a few frames — moving-camera cost only.
  useEffect(() => {
    if (!ready) return;
    const master = masterRef.current as ModelViewerElement | null;
    const mirror = mirrorRef.current as ModelViewerElement | null;
    if (!master || !mirror) return;
    let raf = 0;
    let last = '';
    let still = 0;
    const loop = () => {
      const camera = readCamera(master);
      writeCamera(mirror, camera);
      const key = camera.join();
      still = key === last ? still + 1 : 0;
      last = key;
      raf = still < 12 ? requestAnimationFrame(loop) : 0;
    };
    const sync = () => {
      still = 0;
      if (!raf) raf = requestAnimationFrame(loop);
    };
    master.addEventListener('camera-change', sync);
    master.addEventListener('load', sync); // align initial auto-framing
    return () => {
      cancelAnimationFrame(raf);
      master.removeEventListener('camera-change', sync);
      master.removeEventListener('load', sync);
    };
  }, [ready]);

  useEffect(() => {
    if (!ready || !swarm) return;
    const master = masterRef.current as ModelViewerElement | null;
    const mirror = mirrorRef.current as ModelViewerElement | null;
    if (!master || !mirror) return;
    let gone = false;
    const waiting = new Set<Element>([master, mirror]);
    swarm.follow(() => (master.loaded ? currentView(master) : null));
    const settle = (e: Event) => {
      waiting.delete(e.currentTarget as Element);
      if (waiting.size > 0) return;
      void calm(1500).then(() => {
        if (gone) return;
        swarm.reveal();
        setOpen(true);
      });
    };
    for (const viewer of [master, mirror]) {
      viewer.addEventListener('load', settle, { once: true });
      viewer.addEventListener('error', settle, { once: true });
    }
    return () => {
      gone = true;
      swarm.follow(null);
    };
  }, [ready]);

  useEffect(() => {
    if (!ready) return;
    const viewers = [masterRef.current, mirrorRef.current];
    const onLoad = () => setLoads((n) => n + 1);
    for (const viewer of viewers) viewer?.addEventListener('load', onLoad);
    return () => {
      for (const viewer of viewers) viewer?.removeEventListener('load', onLoad);
    };
  }, [ready]);

  // The pieces that use the texture under the pointer turn amber, on both sides.
  useEffect(() => {
    if (!open || !lit || lit.length === 0) return;
    const amber = kitColor('--ss-accent').map((c) => ((c / 255 + 0.055) / 1.055) ** 2.4); // materials are linear
    const undo: (() => void)[] = [];
    const paint = (strength: number) => undo.forEach((_, i) => tints[i](strength));
    const tints: ((strength: number) => void)[] = [];
    const [originals, optimized] = [mirrorRef, masterRef].map(
      (ref) => (ref.current as ModelViewerElement | null)?.model?.materials ?? [],
    );
    for (const materials of [originals, optimized]) {
      // The run merges identical materials, so a place in the list only holds
      // while both lists are as long; after that only a name can tell.
      const wanted = new Set(lit.map(({ index, name }) =>
        materials.length === originals.length ? materials[index] : materials.find((m) => name && m.name === name),
      ));
      for (const material of wanted) {
        if (!material?.isLoaded) continue;
        const base = [...material.pbrMetallicRoughness.baseColorFactor] as [number, number, number, number];
        const glow = [...material.emissiveFactor] as [number, number, number];
        const tint = (s: number) => {
          material.pbrMetallicRoughness.setBaseColorFactor([
            ...([0, 1, 2] as const).map((k) => base[k] * (1 - s + s * amber[k])),
            base[3],
          ] as typeof base);
          material.setEmissiveFactor([0, 1, 2].map((k) => glow[k] + (amber[k] * 0.42 - glow[k]) * s) as typeof glow);
        };
        tints.push(tint);
        undo.push(() => tint(0));
      }
    }
    let cancel = () => {};
    const wait = setTimeout(() => (cancel = play(320, paint)), still() ? 0 : 420);
    return () => {
      clearTimeout(wait);
      cancel();
      undo.forEach((restore) => restore());
    };
  }, [lit, open, loads]);

  const dragTo = (clientX: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (rect) setWipe(clamp(((clientX - rect.left) / rect.width) * 100));
  };

  // `--wipe` drives both masks, the line, the knob and the labels from CSS.
  // A label hides when it would leave the stage or meet the header link.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const place = () => {
      const box = stage.getBoundingClientRect();
      const link = stage.closest('.cover')?.querySelector('.cover-gh')?.getBoundingClientRect();
      for (const label of stage.querySelectorAll<HTMLElement>('.cv-label')) {
        label.classList.remove('is-hidden');
        const r = label.getBoundingClientRect();
        const outside = r.left < box.left || r.right > box.right;
        const meets =
          !!link && r.left < link.right && link.left < r.right && r.top < link.bottom && link.top < r.bottom;
        label.classList.toggle('is-hidden', outside || meets);
      }
    };
    window.addEventListener('resize', place);
    const put = (value: number) => {
      drawn.current = value;
      stage.style.setProperty('--wipe', `${value}%`);
      place();
    };
    let raf = 0;
    const stop = () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', place);
    };
    if (!open) {
      put(INTRO_FROM);
      return stop;
    }
    if (still()) {
      put(wipe);
      return stop;
    }
    const from = drawn.current;
    if (from > MAX) {
      const cancel = play(INTRO_MS, (t) => {
        put(from + (wipe - from) * (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2));
      });
      return () => {
        cancel();
        stop();
      };
    }
    raf = requestAnimationFrame(function step() {
      const next = drawn.current + (wipe - drawn.current) * 0.3;
      const there = Math.abs(wipe - next) < 0.02;
      put(there ? wipe : next);
      if (!there) raf = requestAnimationFrame(step);
    });
    return stop;
  }, [wipe, open]);

  return (
    <section ref={stageRef} class={`cv-stage${open ? '' : ' is-waiting'}${dragging ? ' is-dragging' : ''}`} aria-label="Before and after" data-testid="compare">
      <div class="cv-glow" aria-hidden="true" />
      {ready && (
        // Orbit limits are released: interactive zoom on the master goes past
        // the default min-radius clamp, and a clamped mirror sticks there
        // (measured: master 5.08m vs mirror clamped at 6.81m). The master's own
        // limits are the only ones that matter — the mirror just obeys.
        <model-viewer
          ref={mirrorRef}
          class="cv-viewer cv-original"
          data-testid="cv-original"
          src={originalUrl}
          alt="Original model"
          camera-orbit={FIRST_ORBIT}
          interaction-prompt="none"
          min-camera-orbit="-Infinity 0deg 0m"
          max-camera-orbit="Infinity 180deg 10000%"
        />
      )}
      <div class="cv-right" aria-hidden="true" />
      {ready && (
        <model-viewer
          ref={masterRef}
          class="cv-viewer cv-optimized"
          data-testid="cv-optimized"
          src={optimizedUrl}
          alt="Optimized model"
          camera-orbit={FIRST_ORBIT}
          camera-controls
          interaction-prompt="none"
        />
      )}
      <div class="cv-line" aria-hidden="true" />
      <div class="cv-labels">
        <span class="cv-label cv-label-original">Original</span>
        <span class="cv-label">Optimized</span>
      </div>
      <div
        class="cv-handle"
        data-testid="cv-handle"
        role="slider"
        aria-label="Compare divider"
        aria-orientation="vertical"
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        aria-valuenow={Math.round(wipe)}
        tabIndex={0}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
          dragTo(e.clientX);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) dragTo(e.clientX);
        }}
        onLostPointerCapture={() => setDragging(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setWipe((w) => clamp(w - STEP));
          else if (e.key === 'ArrowRight') setWipe((w) => clamp(w + STEP));
          else if (e.key === 'Home') setWipe(MIN);
          else if (e.key === 'End') setWipe(MAX);
          else return;
          e.preventDefault();
        }}
      >
        <div class="cv-knob" aria-hidden="true">
          <svg
            width="22"
            height="22"
            viewBox="0 0 22 22"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path class="cv-chevron-left" d="M8 6 3 11l5 5" />
            <path class="cv-chevron-right" d="M14 6l5 5-5 5" />
          </svg>
        </div>
      </div>
    </section>
  );
}
