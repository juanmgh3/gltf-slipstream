// Global quality preset: three pressed-state buttons. The pressed one is the
// preset the user picked, so a click answers at once even while its run is
// still in flight.

import type { QualityPreset } from '../optimizer/types';

const PRESETS: Array<[QualityPreset, string]> = [
  ['maximum', 'Maximum'],
  ['balanced', 'Balanced'],
  ['aggressive', 'Aggressive'],
];

interface ControlsProps {
  preset: QualityPreset;
  onPreset: (preset: QualityPreset) => void;
}

export function Controls({ preset, onPreset }: ControlsProps) {
  return (
    <div
      class="presets"
      role="group"
      aria-label="Quality"
      style={{ '--at': PRESETS.findIndex(([value]) => value === preset) }}
    >
      {PRESETS.map(([value, name]) => (
        <button
          key={value}
          type="button"
          class="preset"
          aria-pressed={value === preset}
          onClick={() => onPreset(value)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}
