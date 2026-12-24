// Design-level assertions over the live UI: the compare stage — divider
// drag moves the shared `--wipe` custom property and the slider's
// `aria-valuenow` together, a programmatic orbit on the OPTIMIZED master
// mirrors onto the ORIGINAL viewer within an epsilon (the rAF catch-up loop,
// not just `camera-change`), the masked-out left half still orbits, both
// model-viewers reach `.loaded`, and the stage runs from the top of the page
// down to the texture band.
import { readFileSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { denseGlb, linesGlb, piecesGlb, plainGlb } from '../test/fixtures/generate';

async function optimizeDense(page: Page) {
  await page.goto('/');
  const input = page.getByTestId('file-input');
  await expect(input).toBeEnabled(); // hydration gate — setInputFiles ignores disabled
  await input.setInputFiles({
    name: 'dense.glb',
    mimeType: 'model/gltf-binary',
    buffer: Buffer.from(await denseGlb()),
  });
  await expect(page.getByRole('region', { name: /results/i })).toBeVisible({ timeout: 30_000 });
}

async function openModel(page: Page, name: string, bytes: Uint8Array) {
  const input = page.getByTestId('file-input');
  await expect(input).toBeEnabled();
  await input.setInputFiles({ name, mimeType: 'model/gltf-binary', buffer: Buffer.from(bytes) });
  const results = page.getByRole('region', { name: /results/i });
  await expect(results).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
}

// The dots leave and the divider sweeps in once both models are ready.
async function stageOpen(page: Page) {
  await waitBothLoaded(page);
  await expect(page.getByTestId('compare')).not.toHaveClass(/is-waiting/);
}

async function waitBothLoaded(page: Page) {
  await page.waitForFunction(
    () => {
      const viewers = [...document.querySelectorAll('model-viewer')] as Array<{ loaded?: boolean }>;
      return viewers.length === 2 && viewers.every((viewer) => viewer.loaded === true);
    },
    undefined,
    { timeout: 30_000 },
  );
}

interface Painted {
  model: { materials: { emissiveFactor: number[]; pbrMetallicRoughness: { baseColorFactor: number[] } }[] };
}

// Which materials glow amber, by place in the list: [original, optimized].
const amberPieces = (page: Page) =>
  page.evaluate(() =>
    ['cv-original', 'cv-optimized'].map((id) => {
      const viewer = document.querySelector(`[data-testid="${id}"]`) as unknown as Painted;
      return viewer.model.materials.flatMap(({ emissiveFactor: [r, , b] }, i) => (r - b > 0.2 ? [i] : []));
    }),
  );

test.describe('compare stage', () => {
  test('both viewers load and the stage runs from the top of the page to the texture band', async ({ page }) => {
    await optimizeDense(page);
    await waitBothLoaded(page);

    const stage = page.getByTestId('compare');
    const stageBox = await stage.boundingBox();
    const viewportHeight = page.viewportSize()?.height ?? 0;
    expect(stageBox).not.toBeNull();
    expect(stageBox!.y).toBeLessThanOrEqual(0.5);
    // The band closes the screen; the stage reaches it exactly.
    const band = (await page.getByRole('region', { name: 'Textures', exact: true }).boundingBox())!;
    expect(band.y + band.height).toBeGreaterThanOrEqual(viewportHeight - 1); // -1px rounding slack
    expect(Math.abs(stageBox!.y + stageBox!.height - band.y)).toBeLessThanOrEqual(0.5);
    // The column of numbers sits beside the stage, never under it.
    const column = (await page.getByTestId('results').boundingBox())!;
    expect(column.x + column.width).toBeLessThanOrEqual(stageBox!.x + 0.5);
  });

  test('both viewers always draw at full resolution', async ({ page }) => {
    // model-viewer reports the lowest resolution it may drop to on every rescale.
    await page.addInitScript(() => {
      const w = window as unknown as { __floors: number[] };
      w.__floors = [];
      document.addEventListener(
        'render-scale',
        (e) => {
          const { minimumDpr, reportedDpr } = (e as CustomEvent<{ minimumDpr: number; reportedDpr: number }>).detail;
          w.__floors.push(minimumDpr / reportedDpr);
        },
        true,
      );
    });
    await optimizeDense(page);
    await waitBothLoaded(page);
    await page.evaluate(() => ((window as unknown as { __floors: number[] }).__floors = []));
    await page.setViewportSize({ width: 1200, height: 760 });
    const floors = () => page.evaluate(() => (window as unknown as { __floors: number[] }).__floors);
    await expect.poll(async () => (await floors()).length).toBeGreaterThanOrEqual(2);
    expect(new Set(await floors())).toEqual(new Set([1]));
  });

  test('both viewers open on the same three-quarter view', async ({ page }) => {
    await optimizeDense(page);
    await waitBothLoaded(page);
    const thetas = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('model-viewer')].map((viewer) =>
          (viewer as unknown as { getCameraOrbit: () => { theta: number } }).getCameraOrbit().theta.toFixed(2),
        ),
      );
    await expect.poll(thetas).toEqual(['0.61', '0.61']); // 35deg
  });

  test('the viewers split with masks, and the left half still orbits', async ({ page }) => {
    await optimizeDense(page);
    await waitBothLoaded(page);
    const masks = await page.evaluate(() =>
      ['cv-original', 'cv-optimized'].map((id) => {
        const style = getComputedStyle(document.querySelector(`[data-testid="${id}"]`)!);
        return { mask: style.maskImage, clip: style.clipPath };
      }),
    );
    for (const { mask, clip } of masks) {
      expect(mask).toContain('linear-gradient');
      expect(clip).toBe('none');
    }

    const theta = () =>
      page.evaluate(
        () =>
          (document.querySelector('[data-testid="cv-optimized"]') as unknown as {
            getCameraOrbit: () => { theta: number };
          }).getCameraOrbit().theta,
      );
    const before = await theta();
    const stage = (await page.getByTestId('compare').boundingBox())!;
    // A drag a quarter of the way in: left of the divider, over the original.
    const y = stage.y + stage.height * 0.6;
    await page.mouse.move(stage.x + stage.width * 0.2, y);
    await page.mouse.down();
    await page.mouse.move(stage.x + stage.width * 0.4, y, { steps: 10 });
    await page.mouse.up();
    await expect.poll(theta).not.toBeCloseTo(before, 2);
  });

  test('dragging the divider moves --wipe and aria-valuenow together', async ({ page }) => {
    await optimizeDense(page);
    await stageOpen(page);

    const stage = page.getByTestId('compare');
    const handle = page.getByTestId('cv-handle');

    const readWipe = () =>
      stage.evaluate((el) => parseFloat(getComputedStyle(el).getPropertyValue('--wipe')));

    expect(await handle.getAttribute('aria-valuenow')).toBe('50');
    await expect.poll(readWipe).toBeCloseTo(50, 1);

    // hover() waits for the handle to be actionable and scrolls it into view —
    // hand-rolled viewport coordinates raced against late layout shifts under
    // full-suite load (flaked at exactly aria-valuenow=50: the press missed).
    await handle.hover();
    await page.mouse.down();
    const stageBox = await stage.boundingBox(); // re-read AFTER the scroll
    expect(stageBox).not.toBeNull();
    const targetX = stageBox!.x + stageBox!.width * 0.25; // drag to ~25%
    const midY = stageBox!.y + stageBox!.height / 2;
    await page.mouse.move(targetX, midY, { steps: 8 });
    await page.mouse.up();

    const draggedValueNow = Number(await handle.getAttribute('aria-valuenow'));
    expect(draggedValueNow).toBeLessThan(45); // moved left, away from the 50 default
    await expect.poll(readWipe).toBeCloseTo(draggedValueNow, 0); // the line lands where the slider says

    // Keyboard support: arrow keys nudge by STEP, clamped [5, 95].
    await handle.focus();
    await page.keyboard.press('ArrowRight');
    const afterArrow = Number(await handle.getAttribute('aria-valuenow'));
    expect(afterArrow).toBe(draggedValueNow + 2);
  });

  test('Scenario: a texture lights its pieces — on both sides, and only while it is focused', async ({ page }) => {
    await page.goto('/');
    await openModel(page, 'plain.glb', await plainGlb());
    await stageOpen(page);
    const paint = () =>
      page.evaluate(() =>
        ['cv-original', 'cv-optimized'].map((id) => {
          const viewer = document.querySelector(`[data-testid="${id}"]`) as unknown as Painted;
          return viewer.model.materials.map((m) => [...m.pbrMetallicRoughness.baseColorFactor, ...m.emissiveFactor]);
        }),
      );
    const before = await paint();
    const texture = page.getByTestId('band-texture').first();
    await texture.focus();
    await expect(texture).toHaveAttribute('aria-pressed', 'true');
    // Amber: red stays well above blue.
    await expect
      .poll(async () => (await paint()).map((side) => side.some(([r, , b]) => r - b > 0.5)))
      .toEqual([true, true]);
    await texture.blur();
    await expect(texture).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(paint).toEqual(before);
  });

  test('a tap lights a texture where taps do not focus buttons', async ({ page }) => {
    await page.goto('/');
    await openModel(page, 'pieces.glb', await piecesGlb(true));
    await stageOpen(page);
    await page.getByTestId('band-texture').evaluate((el) => (el as HTMLElement).click());
    await expect.poll(() => amberPieces(page)).toEqual([[2], [1]]);
  });

  test('only the pieces that use the texture light up when the run merged materials', async ({ page }) => {
    await page.goto('/');
    await openModel(page, 'pieces.glb', await piecesGlb(true));
    await stageOpen(page);
    await page.getByTestId('band-texture').focus();
    await expect.poll(() => amberPieces(page)).toEqual([[2], [1]]);

    // Without names there is no telling which one it became: better none than the wrong one.
    await page.goto('/');
    await openModel(page, 'pieces.glb', await piecesGlb(false));
    await stageOpen(page);
    await page.getByTestId('band-texture').focus();
    await expect.poll(async () => (await amberPieces(page))[0]).toEqual([2]);
    expect((await amberPieces(page))[1]).toEqual([]);
  });

  test('the light stays on when a new run swaps the model under it', async ({ page }) => {
    await page.goto('/');
    await openModel(page, 'pieces.glb', await piecesGlb(true));
    await stageOpen(page);
    await page.getByRole('button', { name: 'Aggressive' }).focus();
    await page.getByTestId('band-texture').hover();
    await expect.poll(() => amberPieces(page)).toEqual([[2], [1]]);
    const src = () => page.getByTestId('cv-optimized').evaluate((el) => (el as unknown as { src: string }).src);
    const first = await src();
    await page.keyboard.press('Enter');
    await expect.poll(src).not.toBe(first);
    await waitBothLoaded(page);
    await expect.poll(() => amberPieces(page)).toEqual([[2], [1]]);
  });

  test('a side label hides when it would leave the stage', async ({ page }) => {
    await optimizeDense(page);
    const handle = page.getByTestId('cv-handle');
    const label = (name: string) => page.getByTestId('compare').getByText(name, { exact: true });
    await expect(label('Original')).toBeVisible();
    await expect(label('Optimized')).toBeVisible();
    await handle.focus();
    await page.keyboard.press('End');
    await expect(label('Optimized')).toBeHidden();
    await expect(label('Original')).toBeVisible();
    await page.keyboard.press('Home');
    await expect(label('Original')).toBeHidden();
    await expect(label('Optimized')).toBeVisible();
  });

  test('a programmatic orbit on the OPTIMIZED master mirrors onto the ORIGINAL overlay', async ({ page }) => {
    await optimizeDense(page);
    await waitBothLoaded(page);

    // Push the master's camera past the default min-radius clamp, then let it
    // settle: the rAF copy loop (not just `camera-change`) is what catches the
    // eased zoom tail and keeps the mirror's *unclamped* limits from lagging.
    await page.evaluate(() => {
      const master = document.querySelector('[data-testid="cv-optimized"]') as HTMLElement & {
        cameraOrbit: string;
        jumpCameraToGoal: () => void;
        getCameraOrbit: () => { theta: number; phi: number; radius: number };
      };
      master.cameraOrbit = '1.2rad 1.1rad 0.6m';
      master.jumpCameraToGoal();
    });

    await page.waitForFunction(
      () => {
        const master = document.querySelector('[data-testid="cv-optimized"]') as unknown as {
          getCameraOrbit: () => { theta: number; phi: number; radius: number };
        };
        const mirror = document.querySelector('[data-testid="cv-original"]') as unknown as {
          getCameraOrbit: () => { theta: number; phi: number; radius: number };
        };
        const m = master.getCameraOrbit();
        const o = mirror.getCameraOrbit();
        const eps = 0.01;
        return (
          Math.abs(m.theta - o.theta) < eps &&
          Math.abs(m.phi - o.phi) < eps &&
          Math.abs(m.radius - o.radius) < eps
        );
      },
      undefined,
      { timeout: 5_000 },
    );
  });
});

// The texture list is a bounded timing table — 24 rows on the demo model
// never over-extend it; the scroll region (not the page) is what carries the
// overflow. The result screen above it fits the first viewport.
test.describe('texture timing table containment', () => {
  async function loadDemo(page: Page) {
    await page.goto('/');
    const demo = page.getByTestId('demo-button');
    await expect(demo).toBeEnabled();
    await demo.click();
    await expect(page.getByRole('region', { name: /results/i })).toBeVisible({ timeout: 120_000 });
  }

  test('the demo model renders all 24 texture rows', async ({ page }) => {
    await loadDemo(page);
    await page.getByRole('button', { name: 'All 24 textures' }).click();
    await expect(page.getByRole('dialog', { name: 'Textures' }).getByTestId('texture-row')).toHaveCount(24);
  });

  test('the scroll region overflows internally while staying bounded', async ({ page }) => {
    await loadDemo(page);
    await page.getByRole('button', { name: 'All 24 textures' }).click();
    const scroll = page.getByTestId('texture-scroll');
    const { scrollHeight, clientHeight } = await scroll.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    // 24 dense rows overflow the region...
    expect(scrollHeight).toBeGreaterThan(clientHeight);
    // ...but the region itself stays bounded well under the viewport, not just
    // shy of it — this is what makes the overflow internal, not page-level.
    const viewportHeight = page.viewportSize()?.height ?? 0;
    expect(clientHeight).toBeLessThan(viewportHeight * 0.6);
  });

  test('the result screen fits within the viewport height', async ({ page }) => {
    await loadDemo(page);
    const screen = await page.getByTestId('cover').boundingBox();
    const column = await page.getByRole('region', { name: /results/i }).boundingBox();
    const viewportHeight = page.viewportSize()?.height ?? 0;
    expect(screen).not.toBeNull();
    expect(screen!.height).toBeLessThanOrEqual(viewportHeight + 0.5);
    expect(column!.y + column!.height).toBeLessThanOrEqual(viewportHeight + 0.5);
  });
});

// The first run shows in the cover's text column: the file name, the phase in
// plain words and a row of dots filling with progress; the result follows.
// A slower-than-default dense fixture (more segments + a bigger texture)
// keeps the worker busy long enough that the running state is reliably
// observable, not a one-frame flash the assertions could race past.
test.describe('first run', () => {
  test('the file, the phase and the progress dots show during the run, then the result', async ({ page }) => {
    await page.goto('/');
    const input = page.getByTestId('file-input');
    await expect(input).toBeEnabled();
    // Every count of filled dots the first run ever paints.
    await page.evaluate(() => {
      const w = window as unknown as { __filled: number[] };
      w.__filled = [];
      new MutationObserver(() => {
        const dots = document.querySelector('.dots-run');
        if (dots) w.__filled.push(dots.querySelectorAll('.is-on').length);
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    });
    await input.setInputFiles({
      name: 'dense.glb',
      mimeType: 'model/gltf-binary',
      buffer: Buffer.from(await denseGlb(150, 1024)),
    });
    const column = page.getByTestId('cover-text');
    await expect(column).toContainText('dense.glb');
    await expect(column.getByRole('heading', { level: 1 })).toHaveText('Making it lighter.');
    await expect(column.getByRole('status')).toHaveText(
      /^(Re-encoding textures, \d+ of 1|Compressing geometry|Writing the file)$/,
    );
    // The status is there at once: only the idle cover makes an entrance.
    await expect(column.getByRole('status')).toHaveCSS('animation-name', 'none');

    await expect(page.getByRole('region', { name: /results/i })).toBeVisible({ timeout: 30_000 });
    const filled = await page.evaluate(() => (window as unknown as { __filled: number[] }).__filled);
    expect(filled[0]).toBeLessThan(filled.at(-1)!);
    expect(filled).toEqual([...filled].sort((a, b) => a - b));
  });
});

// The result leads with "X in. / Y out." and a sentence with the percentage;
// the dot meter states its unit, and the download names its size.
test.describe('result headline', () => {
  test('the headline, sentence, meter and download read as the mockup', async ({ page }) => {
    await optimizeDense(page);

    const results = page.getByRole('region', { name: /results/i });
    await expect(results.getByRole('heading', { level: 1 })).toHaveText(/^\d+(\.\d)? (B|KB|MB) in\.\d+(\.\d)? (B|KB|MB) out\.$/);
    await expect(results.getByTestId('rs-sentence')).toHaveText(
      /^\d+% (lighter\.|heavier than the original\.) It has [\d,]+ vert(ex|ices) and 1 texture, and it never left your machine\.$/,
    );
    await expect(results.getByRole('img')).toHaveAttribute('aria-label', /^\d+ of \d+ dots remain, [\d.]+ (KB|MB) each$/);
    await expect(results).toContainText(/Each dot is [\d.]+ (KB|MB)\. Amber is what you download\./);
    await expect(results.getByRole('link', { name: /^Download \d+(\.\d)? (B|KB|MB)$/ })).toBeVisible();
  });
});

// The page shell — below-fold sections, the demo band with its credit below,
// and no horizontal overflow across the supported viewport range (375 through 2560).
test.describe('page shell', () => {
  test('the cover sentence promises the model stays local', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText(/never leaves your machine\./i).first()).toBeVisible();
  });

  test('the three below-fold sections exist by heading', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /three sectors, one worker/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: /nothing leaves your machine/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: /honest machinery/i })).toBeVisible();
  });

  test('the demo band names the rover and the credits name its source', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('demo-button')).toContainText(/Perseverance/);
    const credits = page.locator('#credits');
    await expect(credits).toContainText(/NASA\/JPL-Caltech/i);
    await expect(credits).toContainText(/CC0/i);
  });

  test('a shared link shows the card — absolute image, real size', async ({ page }) => {
    await page.goto('/');
    const meta = (key: string) =>
      page.locator(`meta[property="${key}"], meta[name="${key}"]`).getAttribute('content', { timeout: 5_000 });

    // Crawlers do not resolve relative image paths.
    const image = new URL((await meta('og:image'))!);
    expect(image.origin).toBe('https://gltf-slipstream.vercel.app');
    expect(await meta('og:url')).toBe('https://gltf-slipstream.vercel.app/');
    expect(await meta('og:title')).toBe(await page.title());
    expect(await meta('og:description')).toBe(await meta('description'));
    expect(await meta('og:image:alt')).toBeTruthy();
    expect(await meta('twitter:card')).toBe('summary_large_image');

    const response = await page.request.get(image.pathname);
    expect(response.headers()['content-type']).toBe('image/png');
    const png = await response.body();
    expect([png.readUInt32BE(16), png.readUInt32BE(20)].map(String)).toEqual([
      await meta('og:image:width'),
      await meta('og:image:height'),
    ]);
  });

  test('the header links to the GitHub repo', async ({ page }) => {
    await page.goto('/');
    const gh = page.getByRole('link', { name: 'Source on GitHub' });
    await expect(gh).toBeVisible();
    await expect(gh).toHaveAttribute('href', 'https://github.com/juanmgh3/gltf-slipstream');
  });

  for (const viewport of [
    { width: 2560, height: 1440 },
    { width: 1440, height: 900 },
    { width: 375, height: 812 },
  ]) {
    test(`no horizontal overflow at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto('/');
      const overflow = await page.evaluate(() => {
        const doc = document.documentElement;
        return doc.scrollWidth - doc.clientWidth;
      });
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
});

type Rect = { left: number; top: number; right: number; bottom: number };

// The text block is the union of the headline, the sentence and the open button.
async function coverRects(page: Page) {
  return page.evaluate(() => {
    const rect = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    };
    const text = [...document.querySelectorAll('[data-testid="cover-text"] > :not(input)')].map(rect);
    const union = text.reduce((a, b) => ({
      left: Math.min(a.left, b.left),
      top: Math.min(a.top, b.top),
      right: Math.max(a.right, b.right),
      bottom: Math.max(a.bottom, b.bottom),
    }));
    return {
      text,
      union,
      mark: rect(document.querySelector('[data-testid="mark"]')!),
      header: rect(document.querySelector('[data-testid="cover"] header')!),
      band: rect(document.querySelector('[data-testid="demo-button"]')!),
      rover: rect(document.querySelector('[data-testid="demo-button"] img')!),
    };
  });
}

const overlaps = (a: Rect, b: Rect) =>
  a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

test.describe('sections', () => {
  const size = (page: Page) => page.locator('[data-size]');
  // Brings step `i` to the reading line; `end` leaves the first one still below it.
  const read = (page: Page, i: number, block: 'center' | 'end' = 'center') =>
    page
      .locator('[data-file-step]')
      .nth(i)
      .evaluate((el, to) => el.scrollIntoView({ block: to, behavior: 'instant' }), block);

  // What stands in each cell of the file, read from the canvas: a = amber, w = white, . = gone.
  const cells = (page: Page) =>
    page.locator('.file-dots canvas').evaluate((canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext('2d')!;
      const gap = canvas.width / 19; // 16 columns and a margin of 1.5 on each side
      return Array.from({ length: 7 }, (_, row) =>
        Array.from({ length: 16 }, (_, column) => {
          const [r, , b, a] = ctx.getImageData((column + 1.78) * gap, (row + 1.78) * gap, 1, 1).data;
          return a < 200 ? '.' : r - b > 100 ? 'a' : 'w';
        }).join(''),
      ).join('');
    });

  test('Scenario: the file sheds its weight — as the steps go by, and back', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await read(page, 0, 'end');
    await expect(size(page)).toHaveText('11.1');
    await read(page, 0);
    await expect(size(page)).toHaveText('9.9');
    await read(page, 1);
    await expect(size(page)).toHaveText('2.9');
    // The rest of the file still waits in its own place, at the end.
    await expect.poll(async () => (await cells(page)).replaceAll('.', '').replace(/^a+/, '')).toBe('ww');
    await read(page, 2);
    // 2.9 MB at 0.1 MB a dot, packed from the first cell on.
    await expect.poll(() => cells(page)).toBe('a'.repeat(29) + '.'.repeat(83));
    await expect(size(page)).toHaveText('2.9');
    await read(page, 0, 'end');
    await expect(size(page)).toHaveText('11.1');
  });

  test('Scenario: the file sheds its weight — with no movement when motion is reduced', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.getByTestId('file-input')).toBeEnabled();
    await expect(page.locator('[data-enter]')).toHaveCount(5);
    const hidden = await page
      .locator('[data-enter]')
      .evaluateAll((all) => all.filter((el) => getComputedStyle(el).opacity !== '1').length);
    expect(hidden).toBe(0);
    await read(page, 2);
    // Every state is final: the figure never passes through another one.
    const seen = await size(page).evaluate(async (el) => {
      const values = new Set<string>();
      for (let i = 0; i < 40; i++) {
        values.add(el.textContent!);
        await new Promise(requestAnimationFrame);
      }
      return [...values];
    });
    expect(seen.filter((value) => !['0.0', '11.1', '2.9'].includes(value))).toEqual([]);
    expect(seen.at(-1)).toBe('2.9');
  });

  test('Scenario: the shown test is the real one — line by line', async ({ page }) => {
    const source = readFileSync('e2e/load-path.spec.ts', 'utf8').replaceAll('\r', '');
    const start = source.indexOf("test('privacy: loading a model");
    const real = source.slice(start, source.indexOf('\n});\n', start) + 4);
    expect(real).toContain('expect(offenders).toEqual([])');
    await page.goto('/');
    expect((await page.locator('.proof code').textContent())!.trimEnd()).toBe(real);
  });

  test('the credits name the versions that are installed', async ({ page }) => {
    await page.goto('/');
    const installed = ['@gltf-transform/core', 'draco3d', '@jsquash/webp', 'comlink', '@google/model-viewer'].map(
      (name) => (JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8')) as { version: string }).version,
    );
    await expect(page.locator('.parts code')).toHaveText(installed);
  });

  test('coming back to the file finds it counting, not already done in one jump', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await read(page, 0);
    await expect(size(page)).toHaveText('9.9');
    await page.locator('footer').evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
    await page.waitForTimeout(1500);
    const seen = page.evaluate(async () => {
      const label = document.querySelector('[data-size]')!;
      const values = new Set<string>();
      for (const start = performance.now(); performance.now() - start < 2500; ) {
        values.add(label.textContent!);
        await new Promise(requestAnimationFrame);
      }
      return [...values];
    });
    await read(page, 2);
    const values = await seen;
    expect(values.at(-1)).toBe('2.9');
    expect(values.length).toBeGreaterThan(6);
  });

  test('the file rests when nothing moves, and does not follow scrolls that are not its own', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __raf: number; __read: number };
      w.__raf = w.__read = 0;
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => {
        w.__raf += 1;
        return raf(cb);
      };
      const rect = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function (this: Element) {
        if (this.hasAttribute('data-file-step')) w.__read += 1;
        return rect.call(this);
      };
    });
    const count = (key: '__raf' | '__read') => page.evaluate((k) => (window as unknown as Record<string, number>)[k], key);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await read(page, 2);
    await expect.poll(() => cells(page)).toBe('a'.repeat(29) + '.'.repeat(83));
    const grid = (await page.locator('.file-dots').boundingBox())!;
    await page.mouse.move(grid.x + 60, grid.y + 20);
    await page.waitForTimeout(1200);
    const before = await count('__raf');
    await page.waitForTimeout(600);
    expect((await count('__raf')) - before).toBeLessThanOrEqual(2);

    await page.locator('footer').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const read0 = await count('__read');
    for (const by of [-40, 40, -40, 40]) {
      await page.mouse.wheel(0, by);
      await page.waitForTimeout(60);
    }
    expect((await count('__read')) - read0).toBe(0);
  });

  test('what waits for its entrance prints, and shows to whoever tabs into it', async ({ page }) => {
    await page.goto('/');
    const heading = page.getByRole('heading', { name: 'Honest machinery.' });
    const list = page.locator('.parts');
    await expect(heading).toHaveCSS('opacity', '0');
    await page.emulateMedia({ media: 'print' });
    await expect(heading).toHaveCSS('opacity', '1');
    await expect(list).toHaveCSS('opacity', '1');
    await page.emulateMedia({ media: 'screen' });
    await expect(list).toHaveCSS('opacity', '0');
    await list.getByRole('link').first().evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
    await expect(list).toHaveCSS('opacity', '1');
  });

  test('a heading that waits for its entrance is announced, and shows on arrival', async ({ page }) => {
    await page.goto('/');
    const heading = page.getByRole('heading', { name: 'Honest machinery.' });
    await expect(heading).toHaveCSS('opacity', '0');
    await heading.scrollIntoViewIfNeeded();
    await page.mouse.wheel(0, 400);
    await expect(heading).toHaveCSS('opacity', '1');
  });
});

test.describe('cover', () => {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 2560, height: 1254 },
    { width: 2560, height: 1440 },
  ]) {
    test(`Scenario: mark is centred on the text at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto('/');
      await page.evaluate(() => document.fonts.ready);
      const { union, mark } = await coverRects(page);
      const textMid = (union.top + union.bottom) / 2;
      const markMid = (mark.top + mark.bottom) / 2;
      expect(mark.bottom - mark.top).toBeGreaterThan(100);
      expect(Math.abs(textMid - markMid)).toBeLessThanOrEqual(4);
    });
  }

  for (const viewport of [
    { width: 400, height: 860 },
    { width: 768, height: 1024 },
    { width: 1440, height: 900 },
    { width: 2560, height: 1440 },
  ]) {
    test(`Scenario: cover fits every size at ${viewport.width}px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto('/');
      await page.evaluate(() => document.fonts.ready);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      const { text, mark, header, band, rover } = await coverRects(page);
      for (const line of text) {
        for (const [name, other] of Object.entries({ mark, header, band, rover })) {
          expect(overlaps(line, other), `${name} overlaps the text`).toBe(false);
        }
      }
    });
  }

  // The share of amber pixels in a piece of the page.
  async function amberShare(page: Page, clip: { x: number; y: number; width: number; height: number }) {
    const shot = (await page.screenshot({ clip })).toString('base64');
    return page.evaluate(async (png) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
      const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(0, 0, image.width, image.height);
      let amber = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] - data[i + 2] > 100) amber++;
      return amber / (data.length / 4);
    }, shot);
  }

  // How much of the stroke is still to be written: 1 = nothing yet, 0 = all of it.
  const unwritten = (page: Page) =>
    page.locator('#sig-cover .sig-pen').evaluate((pen) => parseFloat(getComputedStyle(pen).strokeDashoffset));

  test('Scenario: the promise is signed — the stroke ends fully drawn under "Same shape."', async ({ page }) => {
    await page.goto('/');
    await expect.poll(() => unwritten(page)).toBe(0);
    const words = (await page.getByText('Same shape.', { exact: true }).boundingBox())!;
    const stroke = (await page.locator('.cover-h1 .sig').boundingBox())!;
    expect(Math.abs(stroke.x - words.x)).toBeLessThan(words.width * 0.05);
    expect(stroke.width / words.width).toBeCloseTo(1, 1);
    // Below the middle of the line: under the words, not through them.
    expect(stroke.y).toBeGreaterThan(words.y + words.height * 0.6);
    // Painted from end to end, not only laid out.
    for (const part of [0, 0.45, 0.9]) {
      const clip = { x: stroke.x + stroke.width * part, y: stroke.y, width: stroke.width * 0.1, height: stroke.height };
      expect(await amberShare(page, clip), `at ${part}`).toBeGreaterThan(0.05);
    }
  });

  test('Scenario: the promise is signed — it is there from the start with reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await unwritten(page)).toBe(0);
  });

  for (const viewport of [
    { width: 400, height: 860 },
    { width: 1440, height: 900 },
    { width: 2560, height: 1254 },
  ]) {
    test(`Scenario: rover clear of the button — at ${viewport.width}px`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' }); // measured where it parks, not on its way in
      await page.setViewportSize(viewport);
      await page.goto('/');
      const rover = (await page.getByTestId('demo-button').locator('img').boundingBox())!;
      const button = (await page.getByText('Open a model', { exact: true }).boundingBox())!;
      expect(rover.width).toBeGreaterThan(140);
      expect(rover.x).toBeGreaterThanOrEqual(button.x + button.width);
      // It stands taller than its band, and all of it starts the demo.
      const hits = await page.evaluate(
        ({ x, y, width, height }) =>
          [0.05, 0.3, 0.6, 0.95].map((part) => {
            const [top] = document
              .elementsFromPoint(x + width / 2, y + height * part)
              .filter((el) => el.localName !== 'astro-dev-toolbar'); // only there on the dev server
            return Boolean(top?.closest('[data-testid="demo-button"]'));
          }),
        rover,
      );
      expect(hits).toEqual([true, true, true, true]);
    });
  }

  test('the canvas leaves room above the mark on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 860 });
    await page.goto('/');
    const canvas = (await page.locator('[data-testid="cover"] canvas').boundingBox())!;
    const mark = (await page.getByTestId('mark').boundingBox())!;
    expect(mark.y - canvas.y).toBeGreaterThanOrEqual(16);
  });

  test('the page has one main landmark', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
  });

  test('Scenario: reduced motion shows the still mark', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      const w = window as unknown as { __raf: number };
      w.__raf = 0;
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => {
        w.__raf += 1;
        return raf(cb);
      };
    });
    await page.goto('/');
    await expect(page.getByTestId('file-input')).toBeEnabled();
    await expect(page.getByTestId('mark').locator('img')).toHaveCSS('opacity', '1');
    await expect(page.locator('[data-testid="cover"] canvas')).toHaveCount(0);
    await page.waitForTimeout(300);
    const before = await page.evaluate(() => (window as unknown as { __raf: number }).__raf);
    await page.waitForTimeout(600);
    const after = await page.evaluate(() => (window as unknown as { __raf: number }).__raf);
    expect(after - before).toBe(0);
  });

  test('Scenario: no WebGL — the still mark shows and the run works', async ({ page }) => {
    await page.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
        if (args[0] === 'webgl2' && this.classList.contains('cover-canvas')) return null;
        return get.apply(this, args as Parameters<typeof get>);
      } as typeof get;
    });
    await page.goto('/');
    await expect(page.getByTestId('file-input')).toBeEnabled();
    await page.waitForTimeout(500);
    await expect(page.getByTestId('mark').locator('img')).toHaveCSS('opacity', '1');
    await expect(page.locator('[data-testid="cover"] canvas')).toHaveCount(0);
    await openModel(page, 'plain.glb', await plainGlb());
    await stageOpen(page);
  });

  test('Scenario: nothing to sample — the dots leave when a model has no surface', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __drawn: number };
      w.__drawn = 0;
      const draw = WebGL2RenderingContext.prototype.drawArraysInstanced;
      WebGL2RenderingContext.prototype.drawArraysInstanced = function (this: WebGL2RenderingContext, ...args) {
        if ((this.canvas as HTMLCanvasElement).classList?.contains('cover-canvas')) w.__drawn += 1;
        return draw.apply(this, args);
      };
    });
    const drawnIn = (ms: number) =>
      page.evaluate(async (wait) => {
        const w = window as unknown as { __drawn: number };
        const before = w.__drawn;
        await new Promise((resolve) => setTimeout(resolve, wait));
        return w.__drawn - before;
      }, ms);
    await page.goto('/');
    await expect.poll(() => drawnIn(300)).toBeGreaterThan(3);
    await openModel(page, 'lines.glb', await linesGlb());
    await expect.poll(() => drawnIn(500), { timeout: 15_000 }).toBe(0);
  });

  test('clicks on the result do not pile up and burst on the next cover', async ({ page }) => {
    // The furthest any dot gets, in the canvas's own pixels.
    await page.addInitScript(() => {
      const w = window as unknown as { __reach: { left: number; top: number; right: number; bottom: number } };
      w.__reach = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
      const upload = WebGL2RenderingContext.prototype.bufferData as (...args: unknown[]) => void;
      WebGL2RenderingContext.prototype.bufferData = function (this: WebGL2RenderingContext, ...args: unknown[]) {
        const [, data, usage] = args;
        if (usage === this.STREAM_DRAW && (this.canvas as HTMLCanvasElement).classList?.contains('cover-canvas')) {
          const dots = data as Float32Array;
          for (let i = 0; i < dots.length; i += 10) {
            w.__reach.left = Math.min(w.__reach.left, dots[i]);
            w.__reach.right = Math.max(w.__reach.right, dots[i]);
            w.__reach.top = Math.min(w.__reach.top, dots[i + 1]);
            w.__reach.bottom = Math.max(w.__reach.bottom, dots[i + 1]);
          }
        }
        upload.apply(this, args);
      } as typeof WebGL2RenderingContext.prototype.bufferData;
    });
    await page.goto('/');
    await openModel(page, 'plain.glb', await plainGlb());
    await stageOpen(page);
    await page.waitForTimeout(1200); // the last dots have left
    const stage = (await page.getByTestId('compare').boundingBox())!;
    for (let i = 0; i < 12; i++) await page.mouse.click(stage.x + stage.width * 0.6, stage.y + stage.height * 0.5);
    await page.mouse.move(4, 4);

    await page.getByRole('button', { name: 'Open another model' }).focus();
    await page.evaluate(() => {
      (window as unknown as { __reach: object }).__reach = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    });
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('mark')).toBeVisible();
    await page.waitForTimeout(900);
    const reach = await page.evaluate(
      () => (window as unknown as { __reach: { left: number; top: number; right: number; bottom: number } }).__reach,
    );
    const canvas = (await page.locator('.cover-canvas').boundingBox())!;
    const mark = (await page.getByTestId('mark').boundingBox())!;
    const ROOM = 30; // the mark's own float
    expect(reach.right).toBeGreaterThan(reach.left);
    expect(reach.left).toBeGreaterThan(mark.x - canvas.x - ROOM);
    expect(reach.top).toBeGreaterThan(mark.y - canvas.y - ROOM);
    expect(reach.right).toBeLessThan(mark.x - canvas.x + mark.width + ROOM);
    expect(reach.bottom).toBeLessThan(mark.y - canvas.y + mark.height + ROOM);
  });

  test('the swarm runs when motion is allowed', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __raf: number };
      w.__raf = 0;
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => {
        w.__raf += 1;
        return raf(cb);
      };
    });
    await page.goto('/');
    await expect(page.locator('[data-testid="cover"] canvas')).toHaveCount(1);
    await page.waitForTimeout(300);
    const before = await page.evaluate(() => (window as unknown as { __raf: number }).__raf);
    await page.waitForTimeout(600);
    const after = await page.evaluate(() => (window as unknown as { __raf: number }).__raf);
    expect(after - before).toBeGreaterThan(10);
  });
});

// On a phone the result reads top to bottom: header, stage, numbers, band,
// each full width; the meter and the presets take the column's whole width.
test.describe('phone', () => {
  test('Scenario: phone result reads top to bottom', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 860 });
    await page.goto('/');
    const input = page.getByTestId('file-input');
    await expect(input).toBeEnabled();
    await input.setInputFiles({ name: 'plain.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from(await plainGlb()) });
    const results = page.getByRole('region', { name: /results/i });
    await expect(results).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
    await page.evaluate(() => document.fonts.ready);

    const box = async (locator: Locator) => (await locator.boundingBox())!;
    const header = await box(page.locator('[data-testid="cover"] header'));
    const stage = await box(page.getByTestId('compare'));
    const column = await box(results);
    const meter = await box(results.getByRole('img'));
    const presets = await box(results.getByRole('group', { name: 'Quality' }));
    const download = await box(results.getByRole('link', { name: /^Download/ }));
    const band = await box(page.getByRole('region', { name: 'Textures', exact: true }));

    const order = [header, stage, meter, presets, download, band];
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i].y, `item ${i} starts below item ${i - 1}`).toBeGreaterThanOrEqual(order[i - 1].y + order[i - 1].height - 0.5);
    }
    for (const full of [header, stage, column, band]) {
      expect(full.x).toBeLessThanOrEqual(0.5);
      expect(full.x + full.width).toBeGreaterThanOrEqual(399.5);
    }
    const inner = await results.evaluate((el) => {
      const cs = getComputedStyle(el);
      return el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    });
    expect(Math.abs(meter.width - inner)).toBeLessThanOrEqual(1);
    expect(Math.abs(presets.width - inner)).toBeLessThanOrEqual(1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
