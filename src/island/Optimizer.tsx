// The optimizer island: cover → first run → result. A dropped model is
// analysed and optimized on Balanced straight away; on the result, a preset or
// override change re-runs while the shown result stays on screen. Validation
// happens at this boundary before any bytes cross to the worker; the worker
// only ever sees input the validator admitted.

import * as Comlink from 'comlink';
import { useEffect, useRef, useState } from 'preact/hooks';
import iconDark from '../../slipstream-brand-kit/assets/logo/slipstream-icon-dark.svg?url';
import iconLight from '../../slipstream-brand-kit/assets/logo/slipstream-icon-light.svg?url';
import lettering from '../../slipstream-brand-kit/assets/logo/slipstream-lettering-dark.svg?url';
import type {
  ModelReport,
  OptimizeResult,
  OptimizeSettings,
  PointCloud,
  Progress,
  QualityPreset,
  TextureOverride,
} from '../optimizer/types';
import { validateModelInput } from '../optimizer/validate';
import { dotMeter } from './dots';
import { Dropzone } from './Dropzone';
import { still } from './motion';
import { bandTextures, Dots, Results } from './Results';
import { mountSwarm, type Swarm } from './swarm';
import { TextureList } from './TextureList';
import { createOptimizerClient, type OptimizerClient } from './workerClient';
import './optimizer.css';

interface Model {
  seq: number;
  file: File;
  report: ModelReport;
  cloud: PointCloud;
}

export interface Run {
  key: string;
  settings: OptimizeSettings;
  result: Omit<OptimizeResult, 'glb'>;
  url: string; // object URL of the optimized GLB: download link and viewer src, its only copy
}

// `shown` is the result on screen, `wanted` the settings the user picked; they
// differ only while a re-run is in flight.
type OptimizerState =
  | { phase: 'idle'; busy: boolean; error?: string }
  | { phase: 'running'; model: Model; progress: Progress | null }
  | {
      phase: 'result';
      model: Model;
      shown: Run;
      wanted: OptimizeSettings;
      progress: Progress | null;
      runError?: string;
    };

// The viewers open here, so the dots arrive already facing the same way.
export const FIRST_VIEW = { theta: (35 * Math.PI) / 180, phi: (75 * Math.PI) / 180 };

const IDLE: OptimizerState = { phase: 'idle', busy: false };
const FIRST_RUN: OptimizeSettings = { preset: 'balanced', overrides: {} };

// Bundled demo (CC0, NASA/JPL-Caltech — see public/demo/ATTRIBUTION.md). Click-to-try
// fetches it and pushes it through the exact same path as a dropped file.
const DEMO_URL = '/demo/perseverance.glb';
const DEMO_FILE_NAME = 'perseverance.glb';

// Cache key: the preset plus every override, in a fixed order.
function settingsKey({ preset, overrides }: OptimizeSettings): string {
  const ids = Object.keys(overrides).sort();
  return JSON.stringify([
    preset,
    ids.map((id) => [id, overrides[id].exclude ?? null, overrides[id].quality ?? null, overrides[id].maxResolution ?? null]),
  ]);
}

function phaseSentence(progress: Progress | null, textureCount: number): string {
  if (!progress) return textureCount > 0 ? `Re-encoding textures, 0 of ${textureCount}` : 'Compressing geometry';
  if (progress.phase === 'textures') return `Re-encoding textures, ${progress.done} of ${progress.total}`;
  return progress.phase === 'geometry' ? 'Compressing geometry' : 'Writing the file';
}

// Share of the run each phase stands for on the progress dots.
const PHASE_SPAN: Record<Progress['phase'], [number, number]> = {
  textures: [0, 0.7],
  geometry: [0.7, 0.9],
  writing: [0.9, 1],
};

function runFraction(progress: Progress | null): number {
  if (!progress) return 0;
  const [from, to] = PHASE_SPAN[progress.phase];
  return from + (to - from) * (progress.total > 0 ? progress.done / progress.total : 1);
}

export function Optimizer() {
  const [state, setState] = useState<OptimizerState>(IDLE);
  // Lazy: `Worker` only exists in the browser, and client:load SSRs this
  // component too. A cancelled run kills its worker; the next call makes a new one.
  const clientRef = useRef<OptimizerClient>();
  const getClient = () => (clientRef.current ??= createOptimizerClient());
  // Every run takes the current id; an answer carrying an older id is dropped.
  const runSeq = useRef(0);
  const inFlight = useRef(false);
  const cache = useRef(new Map<string, Run>());
  const modelSeq = useRef(0);
  // Overrides edited in the texture dialog, applied with "Apply".
  const [draft, setDraft] = useState<OptimizeSettings['overrides']>({});
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  // Band thumbnails, made by their own short-lived worker after the first
  // result, so they never delay it and a cancelled run never kills them.
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const thumbsRef = useRef(thumbs);
  const thumbClient = useRef<OptimizerClient>();
  const [over, setOver] = useState(false);
  const [fx, setFx] = useState(false);
  const [roverGone, setRoverGone] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const swarm = useRef<Swarm>();
  const from = useRef<{ image?: HTMLImageElement; x: number; y: number }>({ x: 0, y: 0 });
  // The window listeners are bound once; they read the latest state and
  // handler through these refs.
  const stateRef = useRef(state);
  stateRef.current = state;
  const fileRef = useRef(handleFile);
  fileRef.current = handleFile;

  // The whole window accepts a file drop, in every state; dragged text, links
  // and images keep their native behaviour. dragenter/dragleave fire
  // for every element the cursor crosses; a depth counter keeps the highlight
  // stable until the pointer truly leaves the window.
  useEffect(() => {
    let depth = 0;
    const hasFile = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
    const enter = (e: DragEvent) => {
      if (!hasFile(e)) return;
      e.preventDefault();
      depth += 1;
      setOver(true);
    };
    const hover = (e: DragEvent) => {
      if (!hasFile(e)) return;
      e.preventDefault();
      swarm.current?.carry({ x: e.clientX, y: e.clientY });
    };
    const leave = (e: DragEvent) => {
      if (!hasFile(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth > 0) return;
      setOver(false);
      swarm.current?.carry(null);
    };
    // Only reading a file ignores a drop; a drop during a run cancels it.
    const drop = (e: DragEvent) => {
      if (!hasFile(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      swarm.current?.carry(null);
      const file = e.dataTransfer?.files[0];
      const current = stateRef.current;
      const reading = current.phase === 'idle' && current.busy;
      if (file && !reading) void fileRef.current(file, { x: e.clientX, y: e.clientY });
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', hover);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', hover);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);

  // Changing screens removes the control the user was on. Put focus on the new
  // headline, so keyboards and screen readers continue from there.
  const coverRef = useRef<HTMLDivElement>(null);
  useEffect(() => setFx(!still()), []);
  useEffect(() => {
    if (!fx || !coverRef.current || !canvasRef.current) return;
    const light = document.documentElement.dataset.theme === 'light';
    const mounted = mountSwarm({
      cover: coverRef.current,
      canvas: canvasRef.current,
      iconUrl: light ? iconLight : iconDark,
      first: FIRST_VIEW,
    });
    if (!mounted) return setFx(false);
    swarm.current = mounted;
    return () => mounted.dispose();
  }, [fx]);

  const reading = state.phase === 'idle' && state.busy;
  const resting = state.phase === 'idle' && !state.busy;
  const formed = state.phase === 'idle' ? null : state.model;
  const rerun = state.phase === 'result' && settingsKey(state.wanted) !== state.shown.key;
  const fraction = state.phase === 'idle' ? 0 : state.phase === 'result' && !rerun ? 1 : runFraction(state.progress);
  const rested = useRef(true);
  useEffect(() => {
    if (reading) swarm.current?.read(from.current);
    if (resting && !rested.current) swarm.current?.rest();
    if (resting) setRoverGone(false);
    rested.current = resting;
  }, [reading, resting]);
  useEffect(() => {
    if (formed) swarm.current?.form(formed.cloud);
  }, [formed?.seq]);
  useEffect(() => swarm.current?.sweep(rerun), [rerun]);
  useEffect(() => swarm.current?.progress(fraction), [fraction]);

  const seenPhase = useRef(state.phase);
  useEffect(() => {
    if (seenPhase.current === state.phase) return;
    seenPhase.current = state.phase;
    if (document.activeElement === document.body) {
      coverRef.current?.querySelector('h1')?.focus({ preventScroll: true });
    }
  }, [state.phase]);

  function cancelRun() {
    runSeq.current += 1;
    if (inFlight.current) {
      clientRef.current?.terminate();
      clientRef.current = undefined;
      inFlight.current = false;
    }
  }

  // The cache and the thumbnails live as long as the model.
  function dropModel() {
    cancelRun();
    for (const run of cache.current.values()) URL.revokeObjectURL(run.url);
    cache.current.clear();
    thumbClient.current?.terminate();
    thumbClient.current = undefined;
    for (const url of Object.values(thumbsRef.current)) URL.revokeObjectURL(url);
    thumbsRef.current = {};
    setThumbs({});
  }

  async function loadThumbnails(model: Model) {
    if (model.report.textures.length === 0) return;
    const client = createOptimizerClient();
    thumbClient.current = client;
    try {
      const buffer = await model.file.arrayBuffer();
      const ids = bandTextures(model.report).map((texture) => texture.id);
      const blobs = await client.api.thumbnails(Comlink.transfer(buffer, [buffer]), ids);
      if (thumbClient.current !== client) return;
      thumbsRef.current = Object.fromEntries(Object.entries(blobs).map(([id, blob]) => [id, URL.createObjectURL(blob)]));
      setThumbs(thumbsRef.current);
    } catch {
      // Without thumbnails the band keeps its plain squares.
    } finally {
      client.terminate();
      if (thumbClient.current === client) thumbClient.current = undefined;
    }
  }

  async function handleFile(file: File, at?: { x: number; y: number }) {
    dropModel();
    if (at) {
      from.current = at;
      setRoverGone(false);
    }
    setState({ phase: 'idle', busy: true });
    try {
      const buffer = await file.arrayBuffer();
      const verdict = validateModelInput(new Uint8Array(buffer));
      if (!verdict.ok) {
        setState({ phase: 'idle', busy: false, error: verdict.message });
        return;
      }
      // The buffer is transferred (not copied) to the worker; the File handle stays
      // here so every run and the original viewer can re-read the bytes.
      const { report, cloud } = await getClient().api.analyze(Comlink.transfer(buffer, [buffer]), file.name);
      modelSeq.current += 1;
      const model = { seq: modelSeq.current, file, report, cloud };
      setDraft({});
      setState({ phase: 'running', model, progress: null });
      void import('@google/model-viewer');
      if (await startRun(model, FIRST_RUN)) void loadThumbnails(model);
    } catch {
      setState({
        phase: 'idle',
        busy: false,
        error: 'Could not read this model — the file may be corrupt or use an unsupported layout.',
      });
    }
  }

  async function handleDemo(rover: HTMLImageElement) {
    dropModel();
    const box = rover.getBoundingClientRect();
    from.current = { image: rover, x: box.left + box.width / 2, y: box.top + box.height / 2 };
    setRoverGone(true);
    setState({ phase: 'idle', busy: true });
    try {
      const response = await fetch(DEMO_URL);
      if (!response.ok) throw new Error(`demo fetch failed: ${response.status}`);
      const file = new File([await response.blob()], DEMO_FILE_NAME, { type: 'model/gltf-binary' });
      await handleFile(file);
    } catch {
      setState({ phase: 'idle', busy: false, error: 'Could not load the demo model — please retry.' });
    }
  }

  // Resolves true when this run's result reached the screen.
  async function startRun(model: Model, settings: OptimizeSettings): Promise<boolean> {
    cancelRun();
    const id = runSeq.current;
    const live = () => id === runSeq.current;
    inFlight.current = true;
    try {
      // Re-read from the File handle: every run transfers its buffer away.
      const buffer = await model.file.arrayBuffer();
      if (!live()) return false;
      const { glb, ...result } = await getClient().api.optimize(
        Comlink.transfer(buffer, [buffer]),
        settings,
        Comlink.proxy((progress: Progress) => {
          if (!live()) return;
          setState((current) => (current.phase === 'idle' ? current : { ...current, progress }));
        }),
      );
      if (!live()) return false;
      inFlight.current = false;
      const run: Run = {
        key: settingsKey(settings),
        settings,
        result,
        url: URL.createObjectURL(new Blob([glb], { type: 'model/gltf-binary' })),
      };
      cache.current.set(run.key, run);
      setState({ phase: 'result', model, shown: run, wanted: settings, progress: null });
      return true;
    } catch {
      if (!live()) return false;
      inFlight.current = false;
      setState((current) =>
        current.phase === 'result'
          ? {
              ...current,
              wanted: current.shown.settings,
              progress: null,
              runError: 'That run failed, so this is still the previous result. Try other settings.',
            }
          : {
              phase: 'idle',
              busy: false,
              error: 'Optimization failed — the model loaded, but the run hit an unexpected error.',
            },
      );
      return false;
    }
  }

  // A finished setting answers from the cache; a new one re-runs and cancels
  // whatever was in flight.
  function choose(settings: OptimizeSettings) {
    if (state.phase !== 'result') return;
    const key = settingsKey(settings);
    if (key === settingsKey(state.wanted)) return;
    const cached = cache.current.get(key);
    if (cached) cancelRun();
    else void startRun(state.model, settings);
    setState({
      ...state,
      shown: cached ?? state.shown,
      wanted: settings,
      progress: null,
      runError: undefined,
    });
  }

  // The dialog edits a draft of the applied overrides; closing it any other
  // way than "Apply" leaves them as they were.
  function openTextures() {
    if (state.phase !== 'result') return;
    setDraft(state.wanted.overrides);
    dialogRef.current?.showModal();
  }

  function applyTextures() {
    if (state.phase !== 'result') return;
    dialogRef.current?.close();
    choose({ preset: state.wanted.preset, overrides: draft });
  }

  function reset() {
    dropModel();
    setState(IDLE);
  }

  // Merge a patch into one texture's override; drop cleared fields and empty
  // overrides so the composed settings only carry real user decisions.
  function patchOverride(id: string, patch: Partial<TextureOverride>) {
    setDraft((previous) => {
      const merged: TextureOverride = { ...previous[id], ...patch };
      for (const key of Object.keys(merged) as (keyof TextureOverride)[]) {
        if (merged[key] === undefined) delete merged[key];
      }
      const next = { ...previous };
      if (Object.keys(merged).length === 0) delete next[id];
      else next[id] = merged;
      return next;
    });
  }

  let screen;
  if (state.phase === 'result') {
    const { model, shown, wanted, progress, runError } = state;
    screen = (
      <Results
        key={model.seq}
        file={model.file}
        report={model.report}
        shown={shown}
        wanted={wanted.preset}
        busy={settingsKey(wanted) !== shown.key}
        phase={phaseSentence(progress, model.report.textures.length)}
        runError={runError}
        thumbs={thumbs}
        onPreset={(preset: QualityPreset) => choose({ preset, overrides: wanted.overrides })}
        onTextures={openTextures}
        swarm={fx ? (swarm.current ?? null) : null}
        cloud={model.cloud}
      />
    );
  } else {
    const run = state.phase === 'running' ? state : null;
    const total = run ? dotMeter(run.model.report.byteLength, run.model.report.byteLength).total : 0;
    screen = (
      <Dropzone
        onFile={(file, input) => {
          const box = input.nextElementSibling!.getBoundingClientRect();
          void handleFile(file, { x: box.left + box.width / 2, y: box.top + box.height / 2 });
        }}
        fx={fx}
        roverGone={roverGone && fx}
        onNear={() => {
          const box = coverRef.current?.querySelector('.cover-mark')?.getBoundingClientRect();
          if (box) swarm.current?.pulse(box.left + box.width / 2, box.top + box.height / 2, 0.8);
        }}
        onDemo={handleDemo}
        busy={state.phase === 'idle' && state.busy}
        over={over}
        error={state.phase === 'idle' ? state.error : undefined}
      >
        {run && (
          <>
            <p class="rs-file">{run.model.report.fileName}</p>
            <h1 class="cover-h1 is-lightening" tabIndex={-1} style={{ '--done': runFraction(run.progress) }}>
              Making it lighter.
            </h1>
            <p class="cover-lede" role="status">
              {phaseSentence(run.progress, run.model.report.textures.length)}
            </p>
            <Dots total={total} filled={Math.round(runFraction(run.progress) * total)} tone="run" />
          </>
        )}
      </Dropzone>
    );
  }

  return (
    <>
      <div ref={coverRef} class={`cover${state.phase === 'result' ? ' is-result' : ''}`} data-testid="cover">
        {fx && <canvas ref={canvasRef} class="cover-canvas" aria-hidden="true" />}
        <header class="cover-head">
          <img class="cover-lettering" src={lettering} alt="Slipstream" width="160" height="40" />
          {state.phase === 'result' ? (
            <button class="cover-gh" type="button" onClick={reset}>
              Open another model
            </button>
          ) : (
            <a class="cover-gh" href="https://github.com/juanmgh3/gltf-slipstream" target="_blank" rel="noopener">
              Source on GitHub
            </a>
          )}
        </header>
        {screen}
      </div>
      {state.phase === 'result' && state.model.report.textures.length > 0 && (
        // A press and release on the dialog itself, not its body, is a backdrop
        // click; a drag that only ends there (selecting text) is not.
        <dialog
          ref={dialogRef}
          class="tx-dialog"
          aria-labelledby="tx-dialog-title"
          onPointerDown={(e) => {
            pressedBackdrop.current = e.target === e.currentTarget;
          }}
          onClick={(e) => {
            if (pressedBackdrop.current && e.target === e.currentTarget) e.currentTarget.close();
          }}
        >
          <div class="tx-dialog-body">
            <div class="tx-dialog-head">
              <h2 id="tx-dialog-title" class="tx-dialog-title">
                Textures
              </h2>
              <button type="button" class="tx-dialog-close" onClick={() => dialogRef.current?.close()}>
                Close
              </button>
            </div>
            <TextureList
              textures={state.model.report.textures}
              preset={state.wanted.preset}
              overrides={draft}
              onOverride={patchOverride}
            />
            <button type="button" class="tx-dialog-apply" onClick={applyTextures}>
              Apply
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}
