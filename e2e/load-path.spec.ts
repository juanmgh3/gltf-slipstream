// The load path. A model reaches its result via BOTH drag-and-drop and
// the file picker; invalid input is rejected with a clear message without killing the
// app; and the network carries no model payload (privacy is architectural).
// Fixtures are generated in-memory by the Node side of Playwright — nothing on disk.
import { test, expect, type JSHandle, type Locator, type Page } from '@playwright/test';
import { embeddedGltf, junkBytes, plainGlb } from '../test/fixtures/generate';

// A loaded model runs by itself, so "loaded" is seen as its result screen.
const report = (page: Page) => page.getByRole('region', { name: /results/i });

async function pickFile(page: Page, name: string, bytes: Uint8Array, mimeType: string) {
  const input = page.getByTestId('file-input');
  // The input is server-rendered disabled and enabled on hydration. setInputFiles
  // does NOT wait for enabled (verified), so gate explicitly — a file set before
  // the change handler exists is silently lost, exactly like a too-early real user.
  await expect(input).toBeEnabled();
  await input.setInputFiles({ name, mimeType, buffer: Buffer.from(bytes) });
}

/** Real `drop` event on `target` (the cover by default), carrying a File built inside the page. */
async function dropFile(page: Page, name: string, bytes: Uint8Array, target = '[data-testid="cover"]') {
  await expect(page.getByTestId('file-input')).toBeEnabled(); // hydration gate, as above
  const dataTransfer = await page.evaluateHandle(
    ({ data, fileName }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(data)], fileName));
      return dt;
    },
    { data: Array.from(bytes), fileName: name },
  );
  const spot = page.locator(target).first();
  // The browser only fires `drop` where `dragover` was cancelled; otherwise it
  // navigates to the file.
  expect(await fireDrag(spot, 'dragover', dataTransfer)).toBe(true);
  await spot.dispatchEvent('drop', { dataTransfer });
}

/** Dispatches a drag event and reports whether the page cancelled it. */
const fireDrag = (spot: Locator, type: string, dataTransfer: JSHandle<DataTransfer>) =>
  spot.evaluate(
    (el, { type, dataTransfer }) =>
      !el.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true })),
    { type, dataTransfer },
  );

test('.glb reaches loaded via the file picker', async ({ page }) => {
  await page.goto('/');
  await pickFile(page, 'plain.glb', await plainGlb(), 'model/gltf-binary');
  await expect(report(page)).toBeVisible({ timeout: 30_000 });
  await expect(report(page)).toContainText('plain.glb');
});

test('.glb reaches loaded via drag-and-drop', async ({ page }) => {
  await page.goto('/');
  await dropFile(page, 'plain.glb', await plainGlb());
  await expect(report(page)).toBeVisible({ timeout: 30_000 });
  await expect(report(page)).toContainText('plain.glb');
});

for (const [where, target] of [
  ['the header', '[data-testid="cover"] header'],
  ['the band', '[data-testid="demo-button"]'],
  ['the empty background', 'body'],
]) {
  test(`Scenario: drop anywhere — on ${where}`, async ({ page }) => {
    await page.goto('/');
    await dropFile(page, 'plain.glb', await plainGlb(), target);
    await expect(report(page)).toBeVisible({ timeout: 30_000 });
    await expect(report(page)).toContainText('plain.glb');
  });
}

test('only a dragged file lights the cover up', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('file-input')).toBeEnabled();
  const lit = page.locator('.cover-zone.is-over');
  const carrying = (kind: 'text' | 'file') =>
    page.evaluateHandle((kind) => {
      const dt = new DataTransfer();
      if (kind === 'text') dt.setData('text/plain', 'some words');
      else dt.items.add(new File(['x'], 'x.glb'));
      return dt;
    }, kind);
  const cover = page.getByTestId('cover');
  expect(await fireDrag(cover, 'dragenter', await carrying('text'))).toBe(false);
  await expect(lit).toHaveCount(0);
  const file = await carrying('file');
  expect(await fireDrag(cover, 'dragenter', file)).toBe(true);
  await expect(lit).toHaveCount(1);
  await fireDrag(cover, 'dragleave', file);
  await expect(lit).toHaveCount(0);
});

test('embedded .gltf reaches loaded via the file picker', async ({ page }) => {
  await page.goto('/');
  await pickFile(page, 'embedded.gltf', embeddedGltf(), 'model/gltf+json');
  await expect(report(page)).toBeVisible({ timeout: 30_000 });
  await expect(report(page)).toContainText('embedded.gltf');
});

test('embedded .gltf reaches loaded via drag-and-drop', async ({ page }) => {
  await page.goto('/');
  await dropFile(page, 'embedded.gltf', embeddedGltf());
  await expect(report(page)).toBeVisible({ timeout: 30_000 });
  await expect(report(page)).toContainText('embedded.gltf');
});

test('junk is rejected with a clear error and the app stays alive', async ({ page }) => {
  await page.goto('/');
  await pickFile(page, 'junk.bin', junkBytes(), 'application/octet-stream');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(report(page)).not.toBeVisible();
  // Still alive: a valid model loads right after the rejection.
  await pickFile(page, 'plain.glb', await plainGlb(), 'model/gltf-binary');
  await expect(report(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('alert')).not.toBeVisible();
});

test('privacy: loading a model sends no payload anywhere', async ({ page }) => {
  const FONT_HOSTS = /(^|\.)(fonts\.googleapis\.com|fonts\.gstatic\.com)$/;
  const offenders: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    const sameOrigin = url.origin === 'http://localhost:4321';
    const isFontCdn = FONT_HOSTS.test(url.hostname);
    // Only same-origin static GETs (page, assets, wasm, worker) and the licensed
    // font CDNs may appear; nothing may carry a body.
    if (request.method() !== 'GET' || request.postData() !== null || (!sameOrigin && !isFontCdn)) {
      offenders.push(`${request.method()} ${request.url()}`);
    }
  });
  await page.goto('/');
  await pickFile(page, 'plain.glb', await plainGlb(), 'model/gltf-binary');
  await expect(report(page)).toBeVisible({ timeout: 30_000 });
  expect(offenders).toEqual([]);
});
