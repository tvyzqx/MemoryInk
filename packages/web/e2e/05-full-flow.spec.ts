import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { importImages, writeTestImages } from './helpers.js';

test.describe('Vollständiger User Flow', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-flow-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('Import → Template → Layout → Editor → Export', async ({ page }) => {
    await importImages(page, writeTestImages(tmpDir, 3, 'urlaub'), 'Urlaub 2026');
    await expect(page.getByText(/3 Bilder werden/i)).toBeVisible();

    await page.locator('.template-card').first().click();
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(page.locator('.page-thumbnail').first().getByText('Cover')).toBeVisible();

    await page.locator('[data-page="1"]').click();
    await expect(page.getByText(/Seite 1 von/i)).toBeVisible();

    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await expect(page.getByText('Projekt: Urlaub 2026')).toBeVisible();
    await page.getByRole('button', { name: 'Nur Innenteil' }).click();
    await expect(page.getByRole('button', { name: 'Nur Innenteil' })).toHaveClass(/btn-primary/);
  });

  test('Projekt bleibt nach Reload erhalten und lässt sich öffnen', async ({ page }) => {
    await importImages(page, writeTestImages(tmpDir, 2, 'persist'), 'Reload-Test');
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(page.getByText(/Seiten \(\d+\)/)).toBeVisible();
    // auto-save is debounced (500 ms)
    await page.waitForTimeout(1200);

    await page.reload();
    const saved = page.getByTestId('saved-projects');
    await expect(saved.getByText('Reload-Test')).toBeVisible({ timeout: 5000 });
    await saved.getByRole('listitem').filter({ hasText: 'Reload-Test' }).getByRole('button', { name: 'Öffnen' }).click();

    await expect(page.getByText(/Seiten \(\d+\)/)).toBeVisible();
    // images are restored from IndexedDB (blob URLs recreated after the reload)
    const thumb = page.locator('.image-grid [title="persist-0.jpg"]');
    await thumb.scrollIntoViewIfNeeded();
    // thumbnails load lazily (IntersectionObserver) — poll until the blob URL is set
    await expect
      .poll(() =>
        thumb.evaluate(async (el) => {
          const url = getComputedStyle(el).backgroundImage.match(/url\("?(.*?)"?\)/)?.[1];
          if (!url?.startsWith('blob:')) return false;
          return (await fetch(url)).ok;
        }),
      )
      .toBe(true);
  });
  test('Druckerei-Preset bleibt nach Reload beim Projekt gespeichert', async ({ page }) => {
    await importImages(page, writeTestImages(tmpDir, 1, 'preset'), 'Preset-Test');
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await page.locator('#export-preset').selectOption('druckerei-professional');
    await page.locator('#export-layout').selectOption('spreads');
    await page.waitForTimeout(1200); // debounced auto-save

    await page.reload();
    const saved = page.getByTestId('saved-projects');
    await saved.getByRole('listitem').filter({ hasText: 'Preset-Test' }).getByRole('button', { name: 'Öffnen' }).click();
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await expect(page.locator('#export-preset')).toHaveValue('druckerei-professional');
    await expect(page.locator('#export-layout')).toHaveValue('spreads');
    await expect(page.getByRole('button', { name: 'PDF/X-1a', exact: true })).toHaveClass(/btn-primary/);

    // a new project starts with the default preset (A4 hardcover, PDF/X-4) again
    await page.goto('/');
    await importImages(page, writeTestImages(tmpDir, 1, 'fresh'), 'Neu');
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await expect(page.locator('#export-preset')).toHaveValue('a4-hardcover-60');
    await expect(page.getByRole('button', { name: 'PDF/X-4', exact: true })).toHaveClass(/btn-primary/);

    // "no preset" is kept after a reload (the default does not come back)
    await page.locator('#export-preset').selectOption('');
    await page.waitForTimeout(1200);
    await page.reload();
    await page.getByTestId('saved-projects').getByRole('listitem').filter({ hasText: 'Neu' }).getByRole('button', { name: 'Öffnen' }).click();
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await expect(page.locator('#export-preset')).toHaveValue('');
  });
});
