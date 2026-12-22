// The cover below the header: headline, sentence and "Open a model" on the
// left, the icon as an interactive particle swarm on the right, and the demo
// band along the bottom. Drops are handled at window level by the island.
// During the first run the island passes the run status as children, which
// take the text column's place.

import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import iconDark from '../../slipstream-brand-kit/assets/logo/slipstream-icon-dark.svg?url';
import iconLight from '../../slipstream-brand-kit/assets/logo/slipstream-icon-light.svg?url';
import { mountDropzoneParticles } from './dropzoneParticles';

interface DropzoneProps {
  onFile: (file: File) => void;
  /** Click-to-try: load the bundled demo model through the same path as a drop. */
  onDemo: () => void;
  /** True while a file is being read/analyzed — input is ignored meanwhile. */
  busy: boolean;
  /** A file is being dragged over the window. */
  over: boolean;
  error?: string;
  children?: ComponentChildren;
}

export function Dropzone({ onFile, onDemo, busy, over, error, children }: DropzoneProps) {
  // The input is server-rendered disabled and only enabled once this effect runs
  // after hydration — a file picked before the change handler exists would be lost.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const zoneRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const markRef = useRef<HTMLDivElement>(null);

  // SSR and reduced-motion render the static icon; the canvas swarm is a
  // hydration upgrade. Icon variant follows the active theme (sampled colors:
  // the dark icon's near-white dots would vanish on the light surface).
  const [fx, setFx] = useState(false);
  useEffect(() => {
    setFx(!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }, []);
  useEffect(() => {
    if (!fx || !zoneRef.current || !canvasRef.current || !markRef.current) return;
    const light = document.documentElement.dataset.theme === 'light';
    return mountDropzoneParticles(zoneRef.current, canvasRef.current, markRef.current, light ? iconLight : iconDark);
  }, [fx]);

  return (
    <>
      <div ref={zoneRef} class={`cover-zone${over ? ' is-over' : ''}`}>
        {fx && <canvas ref={canvasRef} class="cover-canvas" aria-hidden="true" />}
        <div ref={markRef} class="cover-mark" data-testid="mark" aria-hidden="true">
          {!fx && <img class="cover-mark-static" src={iconDark} alt="" />}
        </div>
        <div class="cover-text" data-testid="cover-text">
          {children ?? (
            <>
              <h1 class="cover-h1" tabIndex={-1}>
                Lighter models.
                <br />
                Same shape.
              </h1>
              <p class="cover-lede">
                Drop a .glb anywhere on this page. It gets smaller right here in your browser and never leaves
                your machine.
              </p>
              <input
                class="cover-input"
                type="file"
                id="file-input"
                data-testid="file-input"
                accept=".glb,.gltf"
                disabled={busy || !ready}
                onChange={(e) => {
                  const input = e.currentTarget;
                  const file = input.files?.[0];
                  if (file && !busy) onFile(file);
                  input.value = ''; // re-picking the same file must fire change again
                }}
              />
              <label class="cover-open" for="file-input">
                Open a model
              </label>
              {busy && (
                <p class="cover-status" role="status">
                  Reading model…
                </p>
              )}
              {error && (
                <p class="cover-error" role="alert">
                  {error}
                </p>
              )}
            </>
          )}
        </div>
      </div>
      {/* Same hydration gate as the input: a pre-hydration click has no handler. */}
      <button
        class="cover-band"
        type="button"
        data-testid="demo-button"
        disabled={busy || !ready}
        onClick={onDemo}
      >
        <img class="cover-rover" src="/demo/perseverance.webp" alt="" width="800" height="625" />
        <span class="cover-band-text">No model at hand? Take NASA’s Perseverance rover for a run.</span>
      </button>
    </>
  );
}
