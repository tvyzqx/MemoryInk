import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { importImages } from './helpers.js';
import { createTestPng } from './fixtures/create-test-image.js';

/** Select the first page that shows a photo and return its resolution badge */
async function firstBadge(page: Page) {
  const badge = page.getByTestId('page-preview').getByTestId('slot-dpi').first();
  for (const p of await page.locator('[data-page]').all()) {
    await p.click();
    if (await badge.count()) break;
  }
  return badge;
}

test.describe('Bildauflösung im Editor', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-dpi-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('warnt bei zu kleinen Bildern', async ({ page }) => {
    const file = path.join(tmpDir, 'klein.png');
    fs.writeFileSync(file, await createTestPng(300, 300)); // ≈ 35 dpi on a 210 mm page
    await importImages(page, [file]);
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(page.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 5000 });
    const badge = await firstBadge(page);
    await expect(badge).toBeVisible();
    await expect(badge).toHaveAttribute('data-level', 'critical');
    await expect(badge).toContainText('⚠');
    // default preset (A4 hardcover) requires 250 dpi
    await expect(badge).toHaveAttribute('title', /mindestens 250 dpi/);
  });

  test('zeigt die effektive Auflösung live beim Zoomen', async ({ page }) => {
    const file = path.join(tmpDir, 'gross.png');
    fs.writeFileSync(file, await createTestPng(3000, 4200));
    await importImages(page, [file]);
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(page.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 5000 });

    // find the page that holds the photo
    const preview = page.getByTestId('page-preview');
    const badge = await firstBadge(page);
    await expect(badge).toHaveAttribute('data-level', 'ok');
    const before = Number(await badge.getAttribute('data-dpi'));
    // 3000 × 4200 px on an A4 page (216 × 303 mm with bleed) ≈ 350 dpi — the exact value depends on slot and bleed
    expect(before).toBeGreaterThan(200);
    expect(before).toBeLessThan(400);

    const slot = preview.locator('.slot-container').filter({ has: page.getByTestId('slot-dpi') }).first();
    await slot.click();
    const box = (await slot.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 10; i++) {
      await page.mouse.wheel(0, -100); // zoom in to 200 %
    }
    await expect(slot.locator('.slot-zoom-level')).toHaveText('200%');
    const after = Number(await badge.getAttribute('data-dpi'));
    // about half: the visible window halves, the part in the bleed/hardcover wrap (15 mm on the cover) does not
    expect(after).toBeGreaterThan(before * 0.45);
    expect(after).toBeLessThan(before * 0.6);
    await expect(badge).toHaveAttribute('data-level', 'warning');
    await expect(badge).toBeVisible();
  });
  test('übernimmt die Warnschwelle aus dem gewählten Druckerei-Preset', async ({ page }) => {
    const file = path.join(tmpDir, 'mittel.png');
    fs.writeFileSync(file, await createTestPng(2000, 2800)); // ≈ 235 dpi on an A4 page
    await importImages(page, [file]);
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(page.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 5000 });

    // default preset (A4 hardcover): 250 dpi threshold → warning
    let badge = await firstBadge(page);
    const dpi = Number(await badge.getAttribute('data-dpi'));
    expect(dpi).toBeGreaterThanOrEqual(200);
    expect(dpi).toBeLessThan(250);
    await expect(badge).toHaveAttribute('data-level', 'warning');

    // own settings: 200 dpi threshold → ok
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await page.locator('#export-preset').selectOption('');
    await page.getByRole('button', { name: /Zurück/ }).click();
    badge = await firstBadge(page);
    await expect(badge).toHaveAttribute('data-level', 'ok');

    // "Professionelle Druckerei" requires 250 dpi
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await page.locator('#export-preset').selectOption('druckerei-professional');
    await page.getByRole('button', { name: /Zurück/ }).click();
    badge = await firstBadge(page);
    await expect(badge).toHaveAttribute('data-level', 'warning');
    await expect(badge).toHaveAttribute('title', /mindestens 250 dpi/);

    // back to own settings → 200 dpi again
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await page.locator('#export-preset').selectOption('');
    await page.getByRole('button', { name: /Zurück/ }).click();
    badge = await firstBadge(page);
    await expect(badge).toHaveAttribute('data-level', 'ok');
  });
});
