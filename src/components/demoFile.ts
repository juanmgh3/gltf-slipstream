// What the bundled rover weighs on Balanced, in MB, by what each step works on.
// e2e/demo.spec.ts holds these against a real run.
export const DEMO_FILE = [
  { from: 2.852, to: 1.5965 }, // textures
  { from: 8.087, to: 1.1475 }, // geometry
  { from: 0.207, to: 0.1834 }, // the rest of the file
];
