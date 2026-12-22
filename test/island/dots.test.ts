import { describe, expect, it } from 'vitest';
import { dotMeter, resultSentence } from '../../src/island/dots';

const KB = 1024;
const MB = 1024 * 1024;

describe('dotMeter', () => {
  it('Scenario: dot meter scales — at most 120 dots from 10 KB to 500 MB, with the worth of one dot', () => {
    for (const input of [10 * KB, 37 * KB, 999 * KB, 1 * MB, 11.1 * MB, 64 * MB, 120.5 * MB, 500 * MB]) {
      const meter = dotMeter(input, input / 2);
      expect(meter.total).toBeLessThanOrEqual(120);
      expect(meter.total).toBeGreaterThan(12);
      const [figure, scale] = meter.unit.split(' ');
      expect(['KB', 'MB']).toContain(scale);
      const value = Number(figure);
      expect([1, 2, 5]).toContain(Math.round(value / 10 ** Math.floor(Math.log10(value))));
    }
  });

  it('picks the smallest 1-2-5 unit that fits, like the mockup', () => {
    expect(dotMeter(11.1 * MB, 5.5 * MB)).toEqual({ unit: '0.1 MB', total: 111, filled: 55 });
    expect(dotMeter(10 * KB, 4 * KB)).toEqual({ unit: '0.1 KB', total: 100, filled: 40 });
    expect(dotMeter(500 * MB, 100 * MB)).toEqual({ unit: '5 MB', total: 100, filled: 20 });
    expect(dotMeter(121 * MB, 1 * MB).unit).toBe('2 MB');
    expect(dotMeter(120 * MB, 1 * MB).unit).toBe('1 MB');
  });

  it('counts dots by rounding, so they agree with the figures in the headline', () => {
    // 11.147 MB prints as "11.1 MB" and 2.927 MB as "2.9 MB".
    expect(dotMeter(11.147 * MB, 2.927 * MB)).toEqual({ unit: '0.1 MB', total: 111, filled: 29 });
  });

  it('sizes the meter by the heavier side, so growth still fits', () => {
    const meter = dotMeter(10 * MB, 13 * MB);
    expect(meter.total).toBeLessThanOrEqual(120);
    expect(meter.filled).toBe(meter.total);
    expect(meter.unit).toBe('0.2 MB');
  });

  it('never draws an empty download', () => {
    expect(dotMeter(11.1 * MB, 3 * KB).filled).toBe(1);
  });
});

describe('resultSentence', () => {
  it('Scenario: growth is told as growth — a heavier output says heavier with the real percentage', () => {
    expect(resultSentence(1000, 1234, 8, 4)).toBe(
      '23% heavier than the original. It has 8 vertices and 4 textures, and it never left your machine.',
    );
  });

  it('tells savings as lighter', () => {
    expect(resultSentence(11.1 * MB, 5 * MB, 213130, 24)).toBe(
      '55% lighter. It has 213,130 vertices and 24 textures, and it never left your machine.',
    );
  });

  it('uses singular forms and drops the texture clause when there are none', () => {
    expect(resultSentence(100, 50, 1, 1)).toBe(
      '50% lighter. It has 1 vertex and 1 texture, and it never left your machine.',
    );
    expect(resultSentence(100, 50, 3, 0)).toBe('50% lighter. It has 3 vertices, and it never left your machine.');
  });
});
