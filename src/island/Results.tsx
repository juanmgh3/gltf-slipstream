// The result screen: the before/after stage on the right, the numbers on the
// left — "X in. / Y out.", the sentence, warnings, the dot meter, presets and
// the download. While a re-run is in flight everything keeps showing the
// result on screen; the headline, sentence and meter dim and the sentence
// tells the phase. The band under it shows the six heaviest textures and opens
// the full list. The optimized GLB downloads as a client-side blob — bytes
// never leave the machine.

import type { ModelReport, QualityPreset } from '../optimizer/types';
import { CompareViewer } from './CompareViewer';
import { Controls } from './Controls';
import { dotMeter, resultSentence } from './dots';
import { formatBytes } from './format';
import type { Run } from './Optimizer';

interface ResultsProps {
  file: File;
  report: ModelReport;
  shown: Run;
  wanted: QualityPreset;
  busy: boolean;
  phase: string;
  runError?: string;
  thumbs: Record<string, string>; // object URLs by TextureInfo.id
  onPreset: (preset: QualityPreset) => void;
  onTextures: () => void;
}

export function Results({
  file,
  report,
  shown,
  wanted,
  busy,
  phase,
  runError,
  thumbs,
  onPreset,
  onTextures,
}: ResultsProps) {
  const { inputByteLength, outputByteLength } = shown.result;
  const meter = dotMeter(inputByteLength, outputByteLength);
  const downloadName = `${report.fileName.replace(/\.(glb|gltf)$/i, '')}.optimized.glb`;
  const sentence = resultSentence(
    inputByteLength,
    outputByteLength,
    report.meshStats.vertexCount,
    report.textures.length,
  );
  const dim = busy ? ' is-busy' : '';

  return (
    <>
      <section
        class="rs-col"
        role="region"
        aria-label="Results"
        aria-busy={busy}
        data-testid="results"
        data-preset={shown.settings.preset}
      >
        <p class="rs-file">{report.fileName}</p>
        <h1 class={`cover-h1 rs-h1${dim}`} tabIndex={-1}>
          {formatBytes(inputByteLength)} in.
          <br />
          {formatBytes(outputByteLength)} out.
        </h1>
        {/* Sentence and phase share one cell, so swapping them never moves the
            layout. The status line is what screen readers get: the phase while
            a run is in flight, then the new sentence. */}
        <div class="rs-say">
          <p class={`rs-sentence${dim}`} data-testid="rs-sentence" aria-hidden="true">
            {sentence}
          </p>
          <p class={`rs-sentence rs-phase${dim}`} role="status">
            {busy ? phase : sentence}
          </p>
        </div>
        {report.warnings.length > 0 && (
          <ul class="rs-warnings" aria-label="Warnings">
            {report.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        )}
        <div class={`rs-meter${dim}`}>
          <Dots
            total={meter.total}
            filled={meter.filled}
            tone="result"
            label={`${meter.filled} of ${meter.total} dots remain, ${meter.unit} each`}
          />
          <p class="rs-meter-note">Each dot is {meter.unit}. Amber is what you download.</p>
        </div>
        <Controls preset={wanted} onPreset={onPreset} />
        {runError && (
          <p class="rs-error" role="alert">
            {runError}
          </p>
        )}
        <a class="rs-download" href={shown.url} download={downloadName}>
          Download {formatBytes(outputByteLength)}
        </a>
      </section>
      <CompareViewer original={file} optimizedUrl={shown.url} />
      {report.textures.length > 0 && (
        <TextureBand report={report} shown={shown} thumbs={thumbs} onTextures={onTextures} />
      )}
    </>
  );
}

interface TextureBandProps {
  report: ModelReport;
  shown: Run;
  thumbs: Record<string, string>;
  onTextures: () => void;
}

// The six heaviest by original weight: the only ones the band draws.
export function bandTextures(report: ModelReport) {
  return [...report.textures].sort((a, b) => b.byteLength - a.byteLength).slice(0, 6);
}

// A kept or excluded texture shows the same weight twice: that is what happened.
function TextureBand({ report, shown, thumbs, onTextures }: TextureBandProps) {
  const heaviest = bandTextures(report);
  const count = report.textures.length;
  return (
    <section class="rs-band" aria-label="Textures">
      {heaviest.map((texture) => {
        const name = texture.name || `texture ${texture.id}`;
        const after = shown.result.perTexture.find((entry) => entry.id === texture.id)?.after ?? texture.byteLength;
        return (
          <div key={texture.id} class="rs-band-item" data-testid="band-texture">
            {thumbs[texture.id] ? (
              <img class="rs-band-thumb" src={thumbs[texture.id]} alt={name} />
            ) : (
              <span class="rs-band-thumb" role="img" aria-label={name} />
            )}
            <span class="rs-band-weights">
              <strong>{formatBytes(after)}</strong>
              <br />
              <span class="rs-band-was">from {formatBytes(texture.byteLength)}</span>
            </span>
          </div>
        );
      })}
      <button type="button" class="rs-band-all" onClick={onTextures}>
        {count === 1 ? '1 texture' : `All ${count} textures`}
      </button>
    </section>
  );
}

interface DotsProps {
  total: number;
  filled: number;
  // run: progress fills in text colour; result: the download fills in amber.
  tone: 'run' | 'result';
  label?: string;
}

export function Dots({ total, filled, tone, label }: DotsProps) {
  return (
    <div
      class={`dots dots-${tone}`}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-testid="dots"
    >
      {Array.from({ length: total }, (_, i) => (
        <span key={i} class={i < filled ? 'dot is-on' : 'dot'} />
      ))}
    </div>
  );
}
