// The optimize run. A loaded model runs on Balanced by itself and lands on the
// result screen (sizes, sentence) with a downloadable GLB that is smaller,
// carries DRACO + WebP, and re-decodes. Preset changes re-run, answer from the
// cache when already computed, cancel each other and survive a failure. Also
// proves the byte-level half of the overrides contract: an excluded texture's
// bytes survive the run untouched while the rest turn WebP.
import { readFileSync } from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import draco3d from 'draco3d';
import { test, expect, type Page } from '@playwright/test';
import { denseGlb, morphGlb, plainGlb, skinnedGlb, solidPNG } from '../test/fixtures/generate';
import { glbJson } from '../test/helpers/glb';
import { formatBytes } from '../src/island/format';
import { captureArtifact } from './artifacts';

const results = (page: Page) => page.getByRole('region', { name: /results/i });

// The region is busy exactly while the picked settings differ from the shown ones.
async function settled(page: Page, timeout = 30_000) {
  await expect(results(page)).toBeVisible({ timeout });
  await expect(results(page)).toHaveAttribute('aria-busy', 'false', { timeout });
}

async function loadModel(page: Page, name: string, bytes: Uint8Array) {
  await page.goto('/');
  const input = page.getByTestId('file-input');
  await expect(input).toBeEnabled(); // hydration gate — setInputFiles ignores disabled
  await input.setInputFiles({ name, mimeType: 'model/gltf-binary', buffer: Buffer.from(bytes) });
  await settled(page);
}

async function loadDemo(page: Page) {
  await page.goto('/');
  const demo = page.getByTestId('demo-button');
  await expect(demo).toBeEnabled();
  await demo.click();
  await settled(page, 120_000);
}

async function download(page: Page): Promise<Uint8Array> {
  const downloadPromise = page.waitForEvent('download');
  await results(page).getByRole('link', { name: /download/i }).click();
  const file = await downloadPromise;
  return new Uint8Array(readFileSync(await file.path()));
}

const band = (page: Page) => page.getByRole('region', { name: 'Textures', exact: true });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Textures' });

// Overrides are edited in the texture dialog and applied as one re-run.
async function openTextures(page: Page) {
  await band(page).getByRole('button', { name: /^(All \d+ textures|1 texture)$/ }).click();
  await expect(dialog(page)).toBeVisible();
}

async function applyAndDownload(page: Page): Promise<Uint8Array> {
  await dialog(page).getByRole('button', { name: 'Apply' }).click();
  await expect(dialog(page)).toBeHidden();
  await settled(page);
  return download(page);
}

// Counts optimize calls crossing to the worker, and can starve the next one of
// its model bytes so the worker genuinely rejects it.
async function watchRuns(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __runs: number; __failNext: boolean };
    w.__runs = 0;
    w.__failNext = false;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
      const message = args[0] as { type?: string; path?: string[]; argumentList?: Array<{ value: unknown }> };
      if (message?.type === 'APPLY' && message.path?.[0] === 'optimize') {
        w.__runs += 1;
        if (w.__failNext) {
          w.__failNext = false;
          message.argumentList![0] = { ...message.argumentList![0], value: new ArrayBuffer(8) };
        }
      }
      return post.apply(this, args as Parameters<Worker['postMessage']>);
    };
  });
}
const runs = (page: Page) => page.evaluate(() => (window as unknown as { __runs: number }).__runs);

// Everything on the result screen that depends on the shown run.
const readResult = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector('[data-testid="results"]')!;
    const link = root.querySelector('a[download]')!;
    return {
      headline: root.querySelector('h1')!.getAttribute('aria-label'),
      sentence: root.querySelector('[data-testid="rs-sentence"]')!.textContent,
      dots: root.querySelector('[role="img"]')!.getAttribute('aria-label'),
      href: link.getAttribute('href'),
      download: link.textContent,
      // Preact sets src as a property on the custom element, not as an attribute.
      optimized: (document.querySelector('[data-testid="cv-optimized"]') as { src?: string } | null)?.src,
      original: (document.querySelector('[data-testid="cv-original"]') as { src?: string } | null)?.src,
    };
  });

async function waitBothLoaded(page: Page) {
  await page.waitForFunction(
    () => {
      const viewers = [...document.querySelectorAll('model-viewer')] as Array<{ loaded?: boolean }>;
      return viewers.length === 2 && viewers.every((viewer) => viewer.loaded === true);
    },
    undefined,
    { timeout: 120_000 },
  );
}

async function readGlb(glb: Uint8Array) {
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() });
  return io.readBinary(glb);
}

test('the run produces a smaller GLB with DRACO + WebP that re-decodes', async ({ page }) => {
  // The dense grid, not the tiny quads: on a degenerate 8-vert model the DRACO +
  // extension overhead legitimately exceeds the savings.
  const input = await denseGlb();
  await loadModel(page, 'dense.glb', input);
  const output = await download(page);
  captureArtifact('dense-optimized.glb', output); // read back in test/readback.test.ts

  expect(output.byteLength).toBeLessThan(input.byteLength);
  const extensions = glbJson(output).extensionsUsed ?? [];
  expect(extensions).toContain('KHR_draco_mesh_compression');
  expect(extensions).toContain('EXT_texture_webp');
  // Decodable: NodeIO + DRACO decoder read it back without throwing.
  const doc = await readGlb(output);
  expect(doc.getRoot().listMeshes().length).toBeGreaterThan(0);

  // The result screen tells the same story: both sizes and the saving.
  await expect(results(page).getByRole('heading', { level: 1 })).toHaveText(/ in\..* out\./);
  await expect(results(page).getByTestId('rs-sentence')).toContainText(/^\d+% lighter\./);
  await expect(results(page).getByTestId('rs-sentence')).toContainText(/[\d,]+ vertices and 1 texture\b/);
});

test('Scenario: overrides survive the redesign — an excluded texture keeps its exact bytes while the rest become WebP', async ({ page }) => {
  await loadModel(page, 'plain.glb', await plainGlb());
  await openTextures(page);
  await dialog(page)
    .locator('[data-texture-name="base"]')
    .getByRole('checkbox', { name: /exclude/i })
    .check();
  const output = await applyAndDownload(page);

  const doc = await readGlb(output);
  const textures = new Map(doc.getRoot().listTextures().map((t) => [t.getName(), t]));
  const base = textures.get('base')!;
  expect(base.getMimeType()).toBe('image/png');
  expect(Buffer.from(base.getImage()!)).toEqual(Buffer.from(solidPNG(8, 200, 80, 80)));
  for (const name of ['normal', 'mr', 'emissive']) {
    expect(textures.get(name)!.getMimeType()).toBe('image/webp');
  }
});

test('morph and skinned models survive the run without DRACO', async ({ page }) => {
  // Byte-level half of the animation/skinning gate: the written GLB — not just
  // the document graph — must carry no KHR_draco_mesh_compression for these.
  for (const [name, fixture] of [
    ['morph', morphGlb],
    ['skinned', skinnedGlb],
  ] as const) {
    await loadModel(page, `${name}.glb`, await fixture());
    const output = await download(page);
    captureArtifact(`${name}-optimized.glb`, output); // read back in test/readback.test.ts
    expect(glbJson(output).extensionsUsed ?? []).not.toContain('KHR_draco_mesh_compression');
  }
});

test('a skinned model warns non-blocking and its textures are still optimized', async ({ page }) => {
  await loadModel(page, 'skinned.glb', await skinnedGlb(true));
  // The warning is surfaced, and it does NOT block the run.
  await expect(results(page)).toContainText(/skinned mesh detected/i);
  const output = await download(page);

  const doc = await readGlb(output);
  const textures = doc.getRoot().listTextures();
  expect(textures.length).toBe(1);
  expect(textures[0]!.getMimeType()).toBe('image/webp');
  expect(glbJson(output).extensionsUsed ?? []).not.toContain('KHR_draco_mesh_compression');
});

test('quality and max-resolution overrides are reflected in the output', async ({ page }) => {
  // Small grid, oversized 1024² texture — room for the 512 cap to actually bite.
  await loadModel(page, 'bigtex.glb', await denseGlb(8, 1024));
  await openTextures(page);
  const row = dialog(page).locator('[data-texture-name="base"]');
  await row.getByRole('spinbutton', { name: /quality/i }).fill('50');
  await row.getByRole('combobox', { name: /max size/i }).selectOption('512');
  const output = await applyAndDownload(page);

  const doc = await readGlb(output);
  const texture = doc.getRoot().listTextures()[0]!;
  expect(texture.getMimeType()).toBe('image/webp');
  expect(texture.getSize()).toEqual([512, 512]); // the cap was applied on the way out
});

test('the main thread keeps ticking during optimize (work stays in the worker)', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    // Only frames painted while the first run is on screen count.
    const w = window as unknown as { __ticks: number };
    w.__ticks = 0;
    const tick = () => {
      if (document.querySelector('h1')?.textContent === 'Making it lighter.') w.__ticks += 1;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const input = page.getByTestId('file-input');
  await expect(input).toBeEnabled();
  await input.setInputFiles({
    name: 'dense.glb',
    mimeType: 'model/gltf-binary',
    buffer: Buffer.from(await denseGlb(150, 1024)),
  });
  await settled(page);
  const output = await download(page);
  expect(output.byteLength).toBeGreaterThan(0);
  const ticks = await page.evaluate(() => (window as unknown as { __ticks: number }).__ticks);
  expect(ticks).toBeGreaterThanOrEqual(5);
});

test('Scenario: no extra click — a loaded model lands on its result by itself', async ({ page }) => {
  await loadModel(page, 'plain.glb', await plainGlb());
  await expect(results(page)).toContainText('plain.glb');
  await expect(results(page).getByRole('button', { name: 'Balanced' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /^optimize$/i })).toHaveCount(0);
  expect((await download(page)).byteLength).toBeGreaterThan(0);
});

test('focus and announcements follow the screen as it changes', async ({ page }) => {
  await loadModel(page, 'plain.glb', await plainGlb());
  const headline = results(page).getByRole('heading', { level: 1 });
  await expect(headline).toBeFocused();
  // Reading order matches the layout: the presets come before the divider.
  await page.keyboard.press('Tab');
  await expect(results(page).getByRole('button', { name: 'Maximum' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(results(page)).toHaveAttribute('data-preset', 'maximum', { timeout: 30_000 });
  await expect(results(page).getByRole('status')).toHaveText(/^\d+% (lighter|heavier)/);

  await page.getByRole('button', { name: 'Open another model' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: /lighter models/i })).toBeFocused();
});

test('Scenario: preset change updates the result', async ({ page }) => {
  test.setTimeout(240_000);
  await loadDemo(page);
  await waitBothLoaded(page);
  const orbit = () =>
    page.evaluate(() =>
      (document.querySelector('[data-testid="cv-optimized"]') as unknown as {
        getCameraOrbit: () => { theta: number; phi: number; radius: number };
      }).getCameraOrbit(),
    );
  const opening = await orbit();
  // Turn the camera by hand, so a reframe on the swap would show.
  const stage = (await page.getByTestId('compare').boundingBox())!;
  const y = stage.y + stage.height * 0.6;
  await page.mouse.move(stage.x + stage.width * 0.6, y);
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width * 0.85, y - 60, { steps: 12 });
  await page.mouse.up();
  // The camera eases out after the drag: wait until two reads apart agree.
  let turned = await orbit();
  await expect
    .poll(async () => {
      const previous = JSON.stringify(turned);
      await page.waitForTimeout(150);
      turned = await orbit();
      return JSON.stringify(turned) === previous;
    })
    .toBe(true);
  await page.evaluate(() => {
    const w = window as unknown as { __loads: Record<string, number> };
    w.__loads = { original: 0, optimized: 0 };
    for (const name of ['original', 'optimized']) {
      const viewer = document.querySelector(`[data-testid="cv-${name}"]`)! as HTMLElement & { __kept?: boolean };
      viewer.__kept = true;
      viewer.addEventListener('load', () => (w.__loads[name] += 1));
    }
  });
  const before = await readResult(page);

  await results(page).getByRole('button', { name: 'Aggressive' }).click();
  await expect(results(page).getByRole('button', { name: 'Aggressive' })).toHaveAttribute('aria-pressed', 'true');
  await expect(results(page)).toHaveAttribute('data-preset', 'aggressive', { timeout: 60_000 });
  await settled(page);
  await page.waitForFunction(() => (window as unknown as { __loads: { optimized: number } }).__loads.optimized > 0, undefined, {
    timeout: 60_000,
  });
  const after = await readResult(page);

  for (const field of ['headline', 'sentence', 'dots', 'href', 'download', 'optimized'] as const) {
    expect(after[field], field).not.toBe(before[field]);
  }
  expect(after.optimized).toBe(after.href);
  expect(after.original).toBe(before.original);
  const held = await page.evaluate(() => {
    const original = document.querySelector('[data-testid="cv-original"]') as HTMLElement & { __kept?: boolean };
    const master = document.querySelector('[data-testid="cv-optimized"]') as unknown as {
      getCameraOrbit: () => { theta: number; phi: number; radius: number };
    };
    return {
      kept: original.__kept === true,
      loads: (window as unknown as { __loads: { original: number } }).__loads.original,
      orbit: master.getCameraOrbit(),
    };
  });
  expect(held.kept).toBe(true);
  expect(held.loads).toBe(0);
  // The camera held still through the swap.
  expect(Math.abs(turned.theta - opening.theta)).toBeGreaterThan(0.2);
  expect(held.orbit.theta).toBeCloseTo(turned.theta, 2);
  expect(held.orbit.phi).toBeCloseTo(turned.phi, 2);
  expect(held.orbit.radius).toBeCloseTo(turned.radius, 1);
  const output = await download(page);
  expect(output.byteLength).toBeLessThan(5 * 1024 * 1024);
});

test('Scenario: returning to a preset is instant', async ({ page }) => {
  test.setTimeout(180_000);
  await watchRuns(page);
  await loadDemo(page);
  const balanced = await readResult(page);
  await results(page).getByRole('button', { name: 'Aggressive' }).click();
  await expect(results(page)).toHaveAttribute('data-preset', 'aggressive', { timeout: 60_000 });
  await settled(page);
  const started = await runs(page);
  expect(started).toBe(2);
  // The figure counts down on screen and lands on the size the heading announces.
  const h1 = results(page).getByRole('heading', { level: 1 });
  await expect.poll(async () => (await h1.innerText()).replace(/\s+/g, ' ')).toBe(await h1.getAttribute('aria-label'));

  await results(page).getByRole('button', { name: 'Balanced' }).click();
  await expect(results(page)).toHaveAttribute('aria-busy', 'false');
  await expect(results(page)).toHaveAttribute('data-preset', 'balanced');
  expect(await readResult(page)).toMatchObject({ headline: balanced.headline, href: balanced.href });
  expect(await runs(page)).toBe(started);
});

test('Scenario: latest choice wins', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    const w = window as unknown as { __shown: string[] };
    w.__shown = [];
    new MutationObserver((records) => {
      for (const record of records) w.__shown.push((record.target as Element).getAttribute('data-preset') ?? '');
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-preset'] });
  });
  await loadDemo(page);
  await results(page).getByRole('button', { name: 'Maximum' }).click();
  await results(page).getByRole('button', { name: 'Aggressive' }).click();
  await expect(results(page)).toHaveAttribute('data-preset', 'aggressive', { timeout: 60_000 });
  await settled(page);
  // Longer than a Maximum run on the demo (6.2 s measured): a leaked answer would land here.
  await page.waitForTimeout(10_000);
  await expect(results(page)).toHaveAttribute('data-preset', 'aggressive');
  await expect(results(page).getByRole('button', { name: 'Aggressive' })).toHaveAttribute('aria-pressed', 'true');
  const shown = await page.evaluate(() => (window as unknown as { __shown: string[] }).__shown);
  expect(shown).not.toContain('maximum');
});

test('Scenario: failed re-run keeps the last result', async ({ page }) => {
  await watchRuns(page);
  await loadModel(page, 'dense.glb', await denseGlb());
  await waitBothLoaded(page);
  const before = await readResult(page);
  await page.evaluate(() => ((window as unknown as { __failNext: boolean }).__failNext = true));

  await results(page).getByRole('button', { name: 'Aggressive' }).click();
  await expect(results(page).getByRole('alert')).toBeVisible({ timeout: 30_000 });
  await expect(results(page).getByRole('alert')).toContainText(/previous result/i);
  await expect(results(page)).toHaveAttribute('aria-busy', 'false');
  await expect(results(page).getByRole('button', { name: 'Balanced' })).toHaveAttribute('aria-pressed', 'true');
  expect(await readResult(page)).toEqual(before);
  expect(await runs(page)).toBe(2);
  const output = await download(page);
  expect(glbJson(output).extensionsUsed ?? []).toContain('KHR_draco_mesh_compression');
});

test('Scenario: band shows the heaviest six — thumbnails by original weight, weights of the shown run', async ({ page }) => {
  test.setTimeout(240_000);
  const sizes = async (glb: Uint8Array) =>
    new Map((await readGlb(glb)).getRoot().listTextures().map((t) => [t.getName(), t.getImage()!.byteLength]));
  const original = await sizes(new Uint8Array(readFileSync('public/demo/perseverance.glb')));
  const heaviest = [...original].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name]) => name);
  await loadDemo(page);

  const check = async () => {
    const after = await sizes(await download(page));
    const thumbs = band(page).getByRole('img');
    await expect(thumbs).toHaveCount(6);
    expect(await thumbs.evaluateAll((all) => all.map((el) => el.getAttribute('alt') ?? el.getAttribute('aria-label')))).toEqual(heaviest);
    // Real decoded pictures, made in the worker and handed over as blob URLs.
    await expect
      .poll(() =>
        thumbs.evaluateAll((all) =>
          all.every((el) => el instanceof HTMLImageElement && el.src.startsWith('blob:') && el.complete && el.naturalWidth > 0),
        ),
        { timeout: 30_000 },
      )
      .toBe(true);
    const entries = band(page).getByTestId('band-texture');
    for (const [i, name] of heaviest.entries()) {
      await expect(entries.nth(i).locator('strong')).toHaveText(formatBytes(after.get(name)!));
      await expect(entries.nth(i).getByText(/^from /)).toHaveText(`from ${formatBytes(original.get(name)!)}`);
    }
    await expect(band(page).getByRole('button', { name: `All ${original.size} textures` })).toBeVisible();
  };
  await check();
  // The band follows the shown run.
  await results(page).getByRole('button', { name: 'Aggressive' }).click();
  await expect(results(page)).toHaveAttribute('data-preset', 'aggressive', { timeout: 60_000 });
  await settled(page);
  await check();
});

test('Scenario: no textures, no band — the stage takes the full height', async ({ page }) => {
  // Positive control: a textured model gets its band, and the stage stops at it.
  await loadModel(page, 'plain.glb', await plainGlb());
  await expect(band(page)).toBeVisible();
  const withBand = (await page.getByTestId('compare').boundingBox())!;
  const bandBox = (await band(page).boundingBox())!;
  expect(Math.abs(withBand.y + withBand.height - bandBox.y)).toBeLessThanOrEqual(0.5);

  await loadModel(page, 'morph.glb', await morphGlb());
  await expect(results(page)).toContainText('morph.glb');
  await expect(band(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /textures?$/ })).toHaveCount(0);
  const viewport = page.viewportSize()!;
  const stage = (await page.getByTestId('compare').boundingBox())!;
  expect(stage.y + stage.height).toBeGreaterThanOrEqual(viewport.height - 1);
  const column = (await results(page).boundingBox())!;
  expect(column.y + column.height).toBeLessThanOrEqual(viewport.height + 0.5);
  expect(column.x + column.width).toBeLessThanOrEqual(stage.x + 0.5);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBe(0);
});
