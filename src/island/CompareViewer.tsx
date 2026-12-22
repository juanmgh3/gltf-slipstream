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
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';

interface CompareViewerProps {
  original: File;
  optimizedUrl: string;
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

export function CompareViewer({ original, optimizedUrl }: CompareViewerProps) {
  const [ready, setReady] = useState(false);
  const [wipe, setWipe] = useState(50);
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
    void import('@google/model-viewer').then(({ ModelViewerElement }) => {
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

  const dragTo = (clientX: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (rect) setWipe(clamp(((clientX - rect.left) / rect.width) * 100));
  };

  // `--wipe` drives both masks, the line, the knob and the labels from CSS.
  // A label hides when it would leave the stage or meet the header link.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    stage.style.setProperty('--wipe', `${wipe}%`);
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
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [wipe]);

  return (
    <section ref={stageRef} class="cv-stage" aria-label="Before and after" data-testid="compare">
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
          dragTo(e.clientX);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) dragTo(e.clientX);
        }}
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
            <path d="M8 6 3 11l5 5M14 6l5 5-5 5" />
          </svg>
        </div>
      </div>
    </section>
  );
}
