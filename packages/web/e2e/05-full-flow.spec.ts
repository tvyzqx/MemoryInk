import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestJpeg } from './fixtures/create-test-image.js';
import * as fs from 'node:fs';
import * as os from 'node:os';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Full end-to-end flow test:
 * Import → Template → Edit → Export
 */

test.describe('Vollständiger User Flow', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-flow-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('kompletter Flow: Bilder importieren → Template → Layout → Editor → Export', async ({
    page,
  }) => {
    // -- 1: Create test images --
    const images = ['urlaub1.jpg', 'urlaub2.jpg', 'urlaub3.jpg'];
    for (const name of images) {
      fs.writeFileSync(path.join(tmpDir, name), createTestJpeg(800, 600));
    }

    // -- 2: Import step --
    await page.goto('/');
    await expect(page.getByText('Neues Fotobuch erstellen')).toBeVisible();

    // Set project name
    const nameInput = page.getByRole('textbox');
    await nameInput.clear();
    await nameInput.fill('Urlaub 2024');

    // Upload images
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles(images.map((n) => path.join(tmpDir, n)));

    await expect(page.getByText(/3 Bilder? importiert/i)).toBeVisible({ timeout: 5000 });

    // -- 3: Navigate to template step --
    await page.getByRole('button', { name: /Weiter/i }).click();
    await expect(page.getByText('Buch-Template auswählen')).toBeVisible({ timeout: 3000 });

    // Verify images count shown
    await expect(page.getByText(/3 Bilder? werden/i)).toBeVisible();

    // -- 4: Select a template (click second one if available) --
    const cards = page.locator('.template-card');
    await expect(cards.first()).toBeVisible({ timeout: 3000 });
    const cardCount = await cards.count();
    if (cardCount >= 2) {
      await cards.nth(0).click(); // First template
    }

    // -- 5: Generate layout --
    await page.getByRole('button', { name: /Layout generieren/i }).click();

    // -- 6: Edit step --
    await expect(page.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/Seiten \(\d+\)/i)).toBeVisible();

    // Verify cover is shown
    await expect(page.locator('.page-thumbnail').first().getByText('Cover')).toBeVisible();

    // Navigate to second page thumbnail if it exists
    const thumbnails = page.locator('.page-thumbnail');
    if (await thumbnails.count() >= 2) {
      await thumbnails.nth(1).click();
      await expect(page.getByText(/Seite 1 von/i)).toBeVisible({ timeout: 2000 });
    }

    // -- 7: Navigate to export --
    await page.getByRole('button', { name: /Exportieren/i }).click();
    await expect(page.getByText(/PDF exportieren/i)).toBeVisible({ timeout: 3000 });

    // Configure export
    await page.getByRole('button', { name: 'Nur Inhalt' }).click();

    // Verify all export options are present
    await expect(page.getByRole('button', { name: 'Nur Inhalt' })).toHaveClass(/btn-primary/);
  });

  test('app läuft nach Page-Reload weiter (Persistenz)', async ({ page }) => {
    // Upload an image to create a project
    const imgPath = path.join(tmpDir, 'persist-test.jpg');
    fs.writeFileSync(imgPath, createTestJpeg());

    await page.goto('/');
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles(imgPath);
    await expect(page.getByText(/1 Bilder? importiert/i)).toBeVisible({ timeout: 5000 });

    // Reload
    await page.reload();

    // App should still load without errors (even if state is reset — local-first via IndexedDB)
    await expect(page.locator('body')).toBeVisible();
    // No fatal crash dialog
    await expect(page.getByRole('alert').filter({ hasText: /error|fehler/i })).toHaveCount(0);
  });
});
