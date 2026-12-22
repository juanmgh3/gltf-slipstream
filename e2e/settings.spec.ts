// Settings → overrides. The texture dialog, opened from the band under the
// result, shows each texture's effective plan; changing the global preset
// shifts the shown defaults; the three per-texture overrides (exclude /
// quality / max-resolution) are reflected in the row's plan. The byte-level
// half (excluded texture unchanged & not WebP in the output GLB) needs the
// optimize run and lives in optimize-run.spec.ts.
import { test, expect, type Page } from '@playwright/test';
import { denseGlb, plainGlb } from '../test/fixtures/generate';

async function loadModel(page: Page, name: string, bytes: Uint8Array) {
  await page.goto('/');
  const input = page.getByTestId('file-input');
  await expect(input).toBeEnabled(); // hydration gate — setInputFiles ignores disabled
  await input.setInputFiles({ name, mimeType: 'model/gltf-binary', buffer: Buffer.from(bytes) });
  await expect(page.getByRole('region', { name: /results/i })).toHaveAttribute('aria-busy', 'false', {
    timeout: 30_000,
  });
}
const loadPlain = async (page: Page) => loadModel(page, 'plain.glb', await plainGlb());

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Textures' });
const allTextures = (page: Page) =>
  page.getByRole('region', { name: 'Textures', exact: true }).getByRole('button', { name: /^(All \d+ textures|1 texture)$/ });

async function openTextures(page: Page) {
  await allTextures(page).click();
  await expect(dialog(page)).toBeVisible();
}

const row = (page: Page, name: string) => dialog(page).locator(`[data-texture-name="${name}"]`);

test('texture list shows every texture with its roles', async ({ page }) => {
  await loadPlain(page);
  await openTextures(page);
  await expect(dialog(page).getByTestId('texture-row')).toHaveCount(4);
  await expect(row(page, 'base')).toContainText('baseColor');
  await expect(row(page, 'normal')).toContainText('normal');
  await expect(row(page, 'mr')).toContainText('metallicRoughness');
  await expect(row(page, 'mr')).toContainText('occlusion');
  await expect(row(page, 'emissive')).toContainText('emissive');
});

test('changing the preset shifts the shown per-texture defaults', async ({ page }) => {
  await loadPlain(page);
  // balanced (default): color maps lossy q85, data maps lossless, no cap.
  await openTextures(page);
  await expect(row(page, 'base')).toContainText('WebP q85');
  await expect(row(page, 'normal')).toContainText('WebP lossless');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Aggressive' }).click();
  await openTextures(page);
  await expect(row(page, 'base')).toContainText('WebP q75');
  await expect(row(page, 'base')).toContainText('≤2048px');
  await expect(row(page, 'normal')).toContainText('WebP q90');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Maximum' }).click();
  await openTextures(page);
  await expect(row(page, 'base')).toContainText('WebP q95');
  await expect(row(page, 'normal')).toContainText('WebP lossless');
});

test('excluding a texture is reflected in its row only', async ({ page }) => {
  await loadPlain(page);
  await openTextures(page);
  await row(page, 'base').getByRole('checkbox', { name: /exclude/i }).check();
  await expect(row(page, 'base')).toContainText('kept as-is');
  await expect(row(page, 'normal')).toContainText('WebP lossless');
  // And back: unchecking restores the plan.
  await row(page, 'base').getByRole('checkbox', { name: /exclude/i }).uncheck();
  await expect(row(page, 'base')).toContainText('WebP q85');
});

test('a per-texture quality override opts that texture into lossy', async ({ page }) => {
  await loadPlain(page);
  await openTextures(page);
  await row(page, 'normal').getByRole('spinbutton', { name: /quality/i }).fill('60');
  await expect(row(page, 'normal')).toContainText('WebP q60');
  // Clearing the override returns to the preset default.
  await row(page, 'normal').getByRole('spinbutton', { name: /quality/i }).clear();
  await expect(row(page, 'normal')).toContainText('WebP lossless');
});

test('a per-texture max-resolution override caps the plan', async ({ page }) => {
  await loadPlain(page);
  await openTextures(page);
  await row(page, 'base').getByRole('combobox', { name: /max size/i }).selectOption('1024');
  await expect(row(page, 'base')).toContainText('≤1024px');
});

test('Escape closes the dialog without applying, drops the draft and returns focus', async ({ page }) => {
  await loadPlain(page);
  await openTextures(page);
  await row(page, 'base').getByRole('checkbox', { name: /exclude/i }).check();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(allTextures(page)).toBeFocused();
  await expect(page.getByRole('region', { name: /results/i })).toHaveAttribute('aria-busy', 'false');

  await openTextures(page);
  await expect(row(page, 'base').getByRole('checkbox', { name: /exclude/i })).not.toBeChecked();
  await expect(row(page, 'base')).toContainText('WebP q85');
});

test('a click on the backdrop closes the dialog; the close button does too', async ({ page }) => {
  await loadPlain(page);
  await openTextures(page);
  await page.mouse.click(4, 4);
  await expect(dialog(page)).toBeHidden();
  await openTextures(page);
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(allTextures(page)).toBeFocused();
});

test('a drag that starts inside the dialog and ends on the backdrop keeps it open', async ({ page }) => {
  await loadPlain(page);
  await openTextures(page);
  const title = (await dialog(page).getByRole('heading', { name: 'Textures' }).boundingBox())!;
  await page.mouse.move(title.x + 5, title.y + 5);
  await page.mouse.down();
  await page.mouse.move(5, 5, { steps: 4 });
  await page.mouse.up();
  await expect(dialog(page)).toBeVisible();
});

test('a model with one texture offers "1 texture"', async ({ page }) => {
  await loadModel(page, 'dense.glb', await denseGlb());
  await expect(allTextures(page)).toHaveText('1 texture');
  await openTextures(page);
  await expect(dialog(page).getByTestId('texture-row')).toHaveCount(1);
});
