import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestJpeg, TEST_IMAGE_NAME } from './fixtures/create-test-image.js';
import * as fs from 'node:fs';
import * as os from 'node:os';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test.describe('Bilder importieren', () => {
  let tmpDir: string;
  let tmpImagePath: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-e2e-'));
    tmpImagePath = path.join(tmpDir, TEST_IMAGE_NAME);
    fs.writeFileSync(tmpImagePath, createTestJpeg());
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('zeigt Import-Schritt beim Start', async ({ page }) => {
    await expect(page.getByText('Neues Fotobuch erstellen')).toBeVisible();
    await expect(page.getByText('Bilder hierher ziehen')).toBeVisible();
  });

  test('zeigt Tabs für Dateien, immich und Google Photos', async ({ page }) => {
    await expect(page.getByRole('button', { name: 'Dateien' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'immich' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Google Photos' })).toBeVisible();
  });

  test('zeigt immich-Formular beim Tab-Wechsel', async ({ page }) => {
    await page.getByRole('button', { name: 'immich' }).click();
    await expect(page.getByText(/immich/i)).toBeVisible();
  });

  test('Projektname kann geändert werden', async ({ page }) => {
    const input = page.getByRole('textbox');
    await input.clear();
    await input.fill('Mein Urlaub 2024');
    await expect(input).toHaveValue('Mein Urlaub 2024');
  });

  test('importiert Bilder per Datei-Upload', async ({ page }) => {
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles(tmpImagePath);

    // Should show image count and "Weiter" button
    await expect(page.getByText(/1 Bilder? importiert/i)).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('button', { name: /Weiter/i })).toBeVisible();
  });

  test('mehrere Bilder importieren', async ({ page }) => {
    // Create a second test image
    const img2Path = path.join(tmpDir, 'photo2.jpg');
    fs.writeFileSync(img2Path, createTestJpeg());

    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles([tmpImagePath, img2Path]);

    await expect(page.getByText(/2 Bilder? importiert/i)).toBeVisible({ timeout: 5000 });
  });

  test('navigiert zum Template-Schritt nach dem Import', async ({ page }) => {
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles(tmpImagePath);

    await expect(page.getByRole('button', { name: /Weiter/i })).toBeVisible({ timeout: 5000 });
    await page.getByRole('button', { name: /Weiter/i }).click();

    // Should now show template selection
    await expect(page.getByText(/Template/i)).toBeVisible({ timeout: 3000 });
  });
});
