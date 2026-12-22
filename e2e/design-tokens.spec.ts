import { test, expect } from '@playwright/test';

// The brand kit is wired into the shell — `--ss-*` tokens apply and the
// font families resolve (Mona Sans via Google Fonts, wide for display; Azeret
// Mono self-hosted from the kit).

test('--ss-* tokens apply to the shell', async ({ page }) => {
  await page.goto('/');
  const styles = await page.evaluate(() => {
    const body = getComputedStyle(document.body);
    const root = getComputedStyle(document.documentElement);
    return {
      bg: body.backgroundColor,
      color: body.color,
      fontFamily: body.fontFamily,
      accent: root.getPropertyValue('--ss-accent').trim(),
    };
  });
  expect(styles.bg).toBe('rgb(39, 37, 34)'); // --ss-bg #272522 (warm charcoal)
  expect(styles.color).toBe('rgb(253, 253, 253)'); // --ss-text #FDFDFD
  expect(styles.fontFamily).toContain('Mona Sans');
  expect(styles.accent).toBe('#F5B84B');
});

test('the font families load', async ({ page }) => {
  await page.goto('/');
  const loaded = await page.evaluate(async () => {
    // load() forces the fetch (check() alone only reports already-loaded faces).
    await Promise.all([
      document.fonts.load('600 expanded 1rem "Mona Sans"'),
      document.fonts.load('400 1rem "Mona Sans"'),
      document.fonts.load('400 1rem "Azeret Mono"'),
    ]);
    return {
      monaWide: document.fonts.check('600 expanded 1rem "Mona Sans"'),
      mona: document.fonts.check('400 1rem "Mona Sans"'),
      azeret: document.fonts.check('400 1rem "Azeret Mono"'),
    };
  });
  expect(loaded).toEqual({ monaWide: true, mona: true, azeret: true });
});

test('Scenario: headline uses the wide face', async ({ page }) => {
  await page.goto('/');
  const headline = page.locator('h1').first();
  await expect(headline).toBeVisible();
  const face = await headline.evaluate(async (el) => {
    await document.fonts.ready;
    const cs = getComputedStyle(el);
    const font = `${cs.fontWeight} expanded 16px "Mona Sans"`;
    return {
      family: cs.fontFamily,
      stretch: cs.fontStretch,
      wideFaceLoaded: [...document.fonts].some(
        (f) => f.family.replace(/"/g, '') === 'Mona Sans' && f.status === 'loaded' && f.stretch.includes('125%'),
      ),
      renders: document.fonts.check(font),
    };
  });
  expect(face.family.split(',')[0].replace(/"/g, '').trim()).toBe('Mona Sans');
  expect(face.stretch).toBe('125%');
  expect(face.wideFaceLoaded).toBe(true);
  expect(face.renders).toBe(true);
});

test('Scenario: Fontshare is gone', async ({ page }) => {
  const hosts: string[] = [];
  page.on('request', (req) => hosts.push(new URL(req.url()).hostname));
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle');
  expect(hosts.filter((h) => /(^|\.)fontshare\.com$/.test(h))).toEqual([]);
});
