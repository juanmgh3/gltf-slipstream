// Design-level assertions over the live UI: the compare wipe stage — divider
// drag moves the shared `--wipe` custom property and the slider's
// `aria-valuenow` together, a programmatic orbit on the OPTIMIZED master
// mirrors onto the ORIGINAL overlay within an epsilon (the rAF catch-up loop,
// not just `camera-change`), both model-viewers reach `.loaded`, and the
// stage honors its ≥50vh floor.
import { test, expect, type Page } from '@playwright/test';
import { denseGlb } from '../test/fixtures/generate';

async function optimizeDense(page: Page) {
  await page.goto('/');
  const input = page.getByTestId('file-input');
  await expect(input).toBeEnabled(); // hydration gate — setInputFiles ignores disabled
  await input.setInputFiles({
    name: 'dense.glb',
    mimeType: 'model/gltf-binary',
    buffer: Buffer.from(await denseGlb()),
  });
  await expect(page.getByRole('region', { name: /model report/i })).toBeVisible();
  await page.getByRole('button', { name: /optimize/i }).click();
  await expect(page.getByRole('region', { name: /results/i })).toBeVisible({ timeout: 30_000 });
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

test.describe('compare wipe stage', () => {
  test('both viewers load and the stage meets the 50vh floor', async ({ page }) => {
    await optimizeDense(page);
    await waitBothLoaded(page);

    const stage = page.getByTestId('compare');
    const stageBox = await stage.boundingBox();
    const viewportHeight = page.viewportSize()?.height ?? 0;
    expect(stageBox).not.toBeNull();
    expect(stageBox!.height).toBeGreaterThanOrEqual(viewportHeight * 0.5 - 1); // -1px rounding slack
  });

  test('dragging the divider moves --wipe and aria-valuenow together', async ({ page }) => {
    await optimizeDense(page);
    await waitBothLoaded(page);

    const stage = page.getByTestId('compare');
    const handle = page.getByTestId('cv-handle');

    const readWipe = () =>
      stage.evaluate((el) => parseFloat(getComputedStyle(el).getPropertyValue('--wipe')));

    const initialWipe = await readWipe();
    const initialValueNow = await handle.getAttribute('aria-valuenow');
    expect(initialValueNow).toBe('50');
    expect(initialWipe).toBeCloseTo(50, 0);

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
    const draggedWipe = await readWipe();
    expect(draggedValueNow).toBeLessThan(45); // moved left, away from the 50 default
    expect(draggedWipe).toBeCloseTo(draggedValueNow, 0); // the two stay in lockstep

    // Keyboard support: arrow keys nudge by STEP, clamped [5, 95].
    await handle.focus();
    await page.keyboard.press('ArrowRight');
    const afterArrow = Number(await handle.getAttribute('aria-valuenow'));
    expect(afterArrow).toBe(draggedValueNow + 2);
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

// The texture list is a bounded timing table — 24 rows on the
// demo model never over-extend the report panel; the scroll region (not the
// panel, not the page) is what carries the overflow.
test.describe('texture timing table containment', () => {
  async function loadDemo(page: Page) {
    await page.goto('/');
    const demo = page.getByTestId('demo-button');
    await expect(demo).toBeEnabled();
    await demo.click();
    await expect(page.getByRole('region', { name: /model report/i })).toBeVisible({ timeout: 60_000 });
  }

  test('the demo model renders all 24 texture rows', async ({ page }) => {
    await loadDemo(page);
    await expect(page.getByTestId('texture-row')).toHaveCount(24);
  });

  test('the scroll region overflows internally while staying bounded', async ({ page }) => {
    await loadDemo(page);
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

  test('the report panel fits within the viewport height', async ({ page }) => {
    await loadDemo(page);
    const report = page.getByRole('region', { name: /model report/i });
    const box = await report.boundingBox();
    const viewportHeight = page.viewportSize()?.height ?? 0;
    expect(box).not.toBeNull();
    expect(box!.height).toBeLessThanOrEqual(viewportHeight);
  });
});

// Phases read as sectors during a run — S1 TEXTURES · S2
// GEOMETRY · S3 WRITE — and the run region still reports done afterward.
// A slower-than-default dense fixture (more segments + a bigger texture)
// keeps the worker busy long enough that the optimizing state is reliably
// observable, not a one-frame flash the assertions could race past.
test.describe('optimizing sectors', () => {
  test('the three sector labels are visible during a run, then the run completes', async ({ page }) => {
    await page.goto('/');
    const input = page.getByTestId('file-input');
    await expect(input).toBeEnabled();
    await input.setInputFiles({
      name: 'dense.glb',
      mimeType: 'model/gltf-binary',
      buffer: Buffer.from(await denseGlb(150, 1024)),
    });
    await expect(page.getByRole('region', { name: /model report/i })).toBeVisible();
    await page.getByRole('button', { name: /optimize/i }).click();

    const sectorLabels = page.getByTestId('sector-label');
    await expect(sectorLabels).toHaveCount(3);
    await expect(sectorLabels.nth(0)).toContainText(/S1/);
    await expect(sectorLabels.nth(1)).toContainText(/S2/);
    await expect(sectorLabels.nth(2)).toContainText(/S3/);

    await expect(page.getByRole('region', { name: /results/i })).toBeVisible({ timeout: 30_000 });
  });
});

// The done state leads with the savings delta as hero, and
// the download CTA stays reachable by its accessible name.
test.describe('results hero delta', () => {
  test('the hero delta renders a signed percentage and the download CTA is present', async ({ page }) => {
    await optimizeDense(page);

    const results = page.getByRole('region', { name: /results/i });
    const delta = results.getByTestId('rs-savings');
    await expect(delta).toBeVisible();
    await expect(delta).toHaveText(/^[−+]\d+(\.\d+)?%$/);

    await expect(results.getByRole('link', { name: /download/i })).toBeVisible();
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
    await expect(page.getByTestId('mark').locator('img')).toBeVisible();
    await expect(page.locator('[data-testid="cover"] canvas')).toHaveCount(0);
    await page.waitForTimeout(300);
    const before = await page.evaluate(() => (window as unknown as { __raf: number }).__raf);
    await page.waitForTimeout(600);
    const after = await page.evaluate(() => (window as unknown as { __raf: number }).__raf);
    expect(after - before).toBe(0);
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
