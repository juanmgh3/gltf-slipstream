// The bundled demo runs the full flow. Click-to-try loads
// public/demo/perseverance.glb (CC0, NASA/JPL-Caltech) through the exact same
// path as a dropped file, the automatic Balanced run produces a smaller GLB,
// and both compare viewers render it. This is the one E2E against a real heavyweight model.
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { DEMO_FILE } from '../src/components/demoFile';
import { formatBytes } from '../src/island/format';
import { captureArtifact } from './artifacts';

// 213k verts + 24 textures: the run takes real time, unlike the synthetic fixtures.
const RUN_TIMEOUT = 120_000;

// Embedded image byte lengths by name, read straight from the GLB JSON chunk.
function imageSizes(glb: Uint8Array): Map<string, number> {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + view.getUint32(12, true)))) as {
    images: Array<{ name: string; bufferView: number }>;
    bufferViews: Array<{ byteLength: number }>;
  };
  return new Map(json.images.map((image) => [image.name, json.bufferViews[image.bufferView].byteLength]));
}

const jsonSize = (glb: Uint8Array) => new DataView(glb.buffer, glb.byteOffset, glb.byteLength).getUint32(12, true);

// Bytes by what each step works on: textures, geometry, the rest of the file.
function weights(glb: Uint8Array): number[] {
  const textures = [...imageSizes(glb).values()].reduce((sum, size) => sum + size, 0);
  const rest = jsonSize(glb);
  return [textures, glb.byteLength - textures - rest, rest];
}

test('click-to-try → result → compare, end to end on the demo model — Scenario: demo saves more on Balanced — Scenario: privacy holds end to end', async ({ page }) => {
  test.setTimeout(240_000); // two real runs, each allowed RUN_TIMEOUT
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  // Same rule as the load-path privacy test: same-origin static GETs and the licensed
  // font CDNs only; nothing may carry a body.
  const FONT_HOSTS = /(^|\.)(fonts\.googleapis\.com|fonts\.gstatic\.com)$/;
  const offenders: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    const sameOrigin = url.origin === 'http://localhost:4321';
    if (request.method() !== 'GET' || request.postData() !== null || (!sameOrigin && !FONT_HOSTS.test(url.hostname))) {
      offenders.push(`${request.method()} ${request.url()}`);
    }
  });

  await page.goto('/');
  const demo = page.getByTestId('demo-button');
  await expect(demo).toBeEnabled(); // hydration gate, same as the file input
  await demo.click();

  // Loaded through the drop path and run with no further click: the result
  // carries the demo file's identity.
  const results = page.getByRole('region', { name: /results/i });
  await expect(results).toBeVisible({ timeout: RUN_TIMEOUT });
  await expect(results).toContainText('perseverance.glb');
  await expect(results.getByTestId('rs-sentence')).toContainText('%');

  // On a real heavyweight model the output must actually shrink; the artifact
  // feeds the shape-preservation read-back.
  const downloadPromise = page.waitForEvent('download');
  await results.getByRole('link', { name: /download/i }).click();
  const output = new Uint8Array(readFileSync(await (await downloadPromise).path()));
  captureArtifact('perseverance-optimized.glb', output);
  const input = new Uint8Array(readFileSync('public/demo/perseverance.glb'));
  expect(output.byteLength).toBeLessThan(input.byteLength);

  // Balanced keeps any original its WebP would not beat: no texture grows, and the
  // whole file saves at least 70 %. dedup may merge identical images, so the
  // output is checked against the input by name rather than as an equal set.
  const before = imageSizes(input);
  const after = imageSizes(output);
  expect(after.size).toBeGreaterThan(0);
  const grown = [...after].filter(([name, size]) => !before.has(name) || size > (before.get(name) ?? 0));
  expect(grown).toEqual([]);
  expect(1 - output.byteLength / input.byteLength).toBeGreaterThanOrEqual(0.7);

  // Scenario: the weights are real — what the page says about this file is what
  // the run just measured, to the hundredth of a megabyte.
  const [was, is] = [weights(input), weights(output)];
  for (const [i, part] of DEMO_FILE.entries()) {
    expect(part.from).toBeCloseTo(was[i] / 1024 ** 2, 2);
    expect(part.to).toBeCloseTo(is[i] / 1024 ** 2, 2);
  }
  await expect(page.locator('.fold-fig')).toHaveText([
    `${formatBytes(was[0])} in. ${formatBytes(is[0])} out.`,
    `${formatBytes(was[1])} in. ${formatBytes(is[1])} out.`,
    `${formatBytes(input.byteLength)} in. ${formatBytes(output.byteLength)} out.`,
  ]);

  // Both compare viewers present the model — re-rendering IS the decode check.
  await expect(page.locator('model-viewer')).toHaveCount(2);
  await page.waitForFunction(
    () => {
      const viewers = [...document.querySelectorAll('model-viewer')] as Array<{ loaded?: boolean }>;
      return viewers.length === 2 && viewers.every((viewer) => viewer.loaded === true);
    },
    undefined,
    { timeout: RUN_TIMEOUT },
  );

  // A preset change re-runs and its download is a local blob too: the privacy
  // rule holds across the whole session, not just the first run.
  await page.getByRole('button', { name: 'Aggressive' }).click();
  await expect(results).toHaveAttribute('data-preset', 'aggressive', { timeout: RUN_TIMEOUT });
  await expect(results).toHaveAttribute('aria-busy', 'false');
  const secondDownload = page.waitForEvent('download');
  await results.getByRole('link', { name: /download/i }).click();
  const aggressive = new Uint8Array(readFileSync(await (await secondDownload).path()));
  expect(aggressive.byteLength).toBeLessThan(output.byteLength);

  expect(pageErrors).toEqual([]);
  expect(offenders).toEqual([]);
});
