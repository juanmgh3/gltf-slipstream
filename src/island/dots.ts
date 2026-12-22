// Display math for the result screen: the dot meter and the sentence under
// the headline. Pure, so it runs under vitest without a DOM.

import { int } from './format';

export const MAX_DOTS = 120;

const KB = 1024;
const MB = 1024 * 1024;

export interface DotMeter {
  unit: string; // what one dot is worth, e.g. "0.1 MB"
  total: number;
  filled: number; // the dots the download weighs
}

// Rounded, like the figures in the headline: "11.1 MB" draws 111 dots of 0.1 MB.
const dots = (value: number, unit: number) => Math.round(value / unit);

// Unit = the smallest 1, 2 or 5 times a power of ten, in the scale formatBytes
// would print the heavier side in, that keeps the meter at MAX_DOTS or fewer.
export function dotMeter(inputBytes: number, outputBytes: number): DotMeter {
  const heavier = Math.max(inputBytes, outputBytes);
  const [scale, label] = heavier >= MB ? [MB, 'MB'] : [KB, 'KB'];
  const value = heavier / scale;
  let unit = 0;
  for (let power = Math.floor(Math.log10(value / MAX_DOTS)); !unit; power += 1) {
    unit = [1, 2, 5].map((step) => step * 10 ** power).find((candidate) => dots(value, candidate) <= MAX_DOTS) ?? 0;
  }
  return {
    unit: `${Number(unit.toPrecision(1))} ${label}`,
    total: dots(value, unit),
    filled: Math.max(1, dots(outputBytes / scale, unit)),
  };
}

const count = (n: number, one: string, many: string) => `${int.format(n)} ${n === 1 ? one : many}`;

export function resultSentence(input: number, output: number, vertices: number, textures: number): string {
  const lead =
    output > input
      ? `${Math.round((output / input - 1) * 100)}% heavier than the original.`
      : `${Math.round((1 - output / input) * 100)}% lighter.`;
  const has =
    textures > 0
      ? `${count(vertices, 'vertex', 'vertices')} and ${count(textures, 'texture', 'textures')}`
      : count(vertices, 'vertex', 'vertices');
  return `${lead} It has ${has}, and it never left your machine.`;
}
