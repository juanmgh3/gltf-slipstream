// The cover below the header: headline, sentence and "Open a model" on the
// left, the icon as an interactive particle swarm on the right, and the demo
// band along the bottom. Drops are handled at window level by the island.
// During the first run the island passes the run status as children, which
// take the text column's place.

import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Signature } from './Signature';
import iconDark from '../../slipstream-brand-kit/assets/logo/slipstream-icon-dark.svg?url';

interface DropzoneProps {
  onFile: (file: File, from: HTMLElement) => void;
  /** Click-to-try: load the bundled demo model through the same path as a drop. */
  onDemo: (rover: HTMLImageElement) => void;
  onNear: () => void;
  fx: boolean;
  roverGone: boolean;
  /** True while a file is being read/analyzed — input is ignored meanwhile. */
  busy: boolean;
  /** A file is being dragged over the window. */
  over: boolean;
  error?: string;
  children?: ComponentChildren;
}

export function Dropzone({ onFile, onDemo, onNear, fx, roverGone, busy, over, error, children }: DropzoneProps) {
  // The input is server-rendered disabled and only enabled once this effect runs
  // after hydration — a file picked before the change handler exists would be lost.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  return (
    <>
      <div class={`cover-zone${over ? ' is-over' : ''}`}>
        <div class="cover-mark" data-testid="mark" aria-hidden="true">
          {!fx && <img class="cover-mark-static" src={iconDark} alt="" />}
        </div>
        <div class="cover-text" data-testid="cover-text">
          {children ?? (
            <>
              <h1 class="cover-h1" tabIndex={-1}>
                <span class="rise">Lighter models.</span>
                <br />
                <span class="signed">
                  <span class="rise">Same shape.</span>
                  <Signature id="sig-cover" />
                </span>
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
                  if (file && !busy) onFile(file, input);
                  input.value = ''; // re-picking the same file must fire change again
                }}
              />
              <label class="cover-open" for="file-input" onPointerEnter={onNear}>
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
        onClick={(e) => onDemo(e.currentTarget.querySelector('img')!)}
      >
        <span class="cover-band-text">
          No model at hand? <span class="cover-band-go">Take NASA’s Perseverance rover for a run.</span>
        </span>
        <img class={`cover-rover${roverGone ? ' is-gone' : ''}`} src="/demo/perseverance.webp" alt="" width="800" height="625" />
      </button>
    </>
  );
}
