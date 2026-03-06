import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestJpeg, TEST_IMAGE_NAME } from './fixtures/create-test-image.js';
import * as fs from 'node:fs';
import * as os from 'node:os';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ============================================
// Helper: navigate to edit step
// ============================================

async function goToEditStep(page: Page, tmpDir: string, imageCount = 3) {
  // Upload images
  const files: string[] = [];
  for (let i = 0; i < imageCount; i++) {
    const imgPath = path.join(tmpDir, `photo-${i}.jpg`);
    fs.writeFileSync(imgPath, createTestJpeg());
    files.push(imgPath);
  }

  await page.goto('/');
  const fileInput = page.locator('input[type="file"]');
  await fileInput.setInputFiles(files);
  await expect(page.getByRole('button', { name: /Weiter/i })).toBeVisible({ timeout: 5000 });
  await page.getByRole('button', { name: /Weiter/i }).click();

  await expect(page.getByText('Buch-Template auswählen')).toBeVisible({ timeout: 3000 });
  await page.getByRole('button', { name: /Layout generieren/i }).click();

  // Wait for edit step
  await expect(page.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 5000 });
}

test.describe('Seiten bearbeiten', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-edit-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('zeigt Sidebar mit Seiten', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    await expect(page.getByText(/Seiten \(\d+\)/i)).toBeVisible();
  });

  test('zeigt Cover als erste Seite in der Sidebar', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    await expect(page.locator('.page-thumbnail').first().getByText('Cover')).toBeVisible();
  });

  test('zeigt aktuell ausgewählte Seite im Editor', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    // Page info label should be visible (Cover or page number)
    await expect(page.getByText(/Cover|Seite \d+ von/i)).toBeVisible();
  });

  test('navigiert zur nächsten Seite über Sidebar-Klick', async ({ page }) => {
    await goToEditStep(page, tmpDir, 5);
    const thumbnails = page.locator('.page-thumbnail');
    const count = await thumbnails.count();

    if (count >= 2) {
      await thumbnails.nth(1).click();
      await expect(page.getByText(/Seite 1 von/i)).toBeVisible({ timeout: 2000 });
    }
  });

  test('Undo-Button ist initial deaktiviert', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    const undoBtn = page.getByTitle(/Rückgängig/i);
    await expect(undoBtn).toBeDisabled();
  });

  test('Redo-Button ist initial deaktiviert', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    const redoBtn = page.getByTitle(/Wiederholen/i);
    await expect(redoBtn).toBeDisabled();
  });

  test('zeigt Template-Name im Editor', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    // Template name should be visible (e.g. "Querformat", "Zweispaltig", etc.)
    const templateName = page.locator('.main-content').getByText(/\w+/).first();
    await expect(templateName).toBeVisible();
  });

  test('zeigt "Template ändern" Button', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    await expect(page.getByRole('button', { name: /Template ändern/i })).toBeVisible();
  });

  test('"Template ändern" navigiert zurück zur Vorlage-Auswahl', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    await page.getByRole('button', { name: /Template ändern/i }).click();
    await expect(page.getByText('Buch-Template auswählen')).toBeVisible({ timeout: 3000 });
  });

  test('zeigt "Exportieren" Button', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    await expect(page.getByRole('button', { name: /Exportieren/i })).toBeVisible();
  });

  test('zeigt Bilder-Sidebar rechts', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    // Image sidebar shows imported images
    const imageSidebar = page.locator('.image-sidebar, aside').last();
    await expect(imageSidebar).toBeVisible();
  });
});

test.describe('Keyboard Shortcuts im Editor', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-kbd-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('Ctrl+Z löst keine Aktion aus wenn nichts rückgängig zu machen ist', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    const undoBtn = page.getByTitle(/Rückgängig/i);
    await expect(undoBtn).toBeDisabled();

    // Ctrl+Z should not cause errors
    await page.keyboard.press('Control+z');
    await expect(undoBtn).toBeDisabled();
  });
});
