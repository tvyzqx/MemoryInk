import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToEditStep } from './helpers.js';

test.describe('Seiten bearbeiten', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-edit-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('zeigt Seitenliste mit Cover zuerst', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    await expect(page.getByText(/Seiten \(\d+\)/i)).toBeVisible();
    await expect(page.locator('.page-thumbnail').first().getByText('Cover')).toBeVisible();
    await expect(page.getByText('Cover', { exact: true }).last()).toBeVisible();
  });

  test('navigiert über die Seitenliste', async ({ page }) => {
    await goToEditStep(page, tmpDir, 5);
    await page.locator('.page-thumbnail').nth(1).click();
    await expect(page.getByText(/Seite 1 von/i)).toBeVisible({ timeout: 2000 });
  });

  test('Undo/Redo per Tastatur für Textänderungen', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    await page.locator('.page-thumbnail').nth(1).click();
    const preview = page.getByTestId('page-preview');
    await preview.locator('.slot-container').filter({ hasText: 'Doppelklick' }).first().dblclick();
    await page.keyboard.type('Rückgängig-Test');
    await preview.click({ position: { x: 3, y: 3 } });
    await expect(preview.getByText('Rückgängig-Test')).toBeVisible();

    await page.keyboard.press('Control+z');
    await expect(preview.getByText('Rückgängig-Test')).toHaveCount(0);
    await expect(page.getByTitle(/Wiederholen/i)).toBeEnabled();
    await page.keyboard.press('Control+Shift+z');
    await expect(preview.getByText('Rückgängig-Test')).toBeVisible();
  });

  test('Seitenvorschau hat die Proportionen des Buchformats', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    const box = await page.getByTestId('page-preview').boundingBox();
    expect(box).not.toBeNull();
    // default template is square (210 × 210 mm)
    expect(Math.abs(box!.width - box!.height)).toBeLessThan(2);
  });

  test('Text per Doppelklick bearbeiten und Schrift wählen', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    await page.locator('.page-thumbnail').nth(1).click(); // title page
    const slot = page.getByTestId('page-preview').locator('.slot-container').filter({ hasText: 'Doppelklick' }).first();
    await slot.dblclick();
    await page.keyboard.type('Unsere Reise');
    await page.getByTestId('page-preview').click({ position: { x: 3, y: 3 } });
    const edited = page.getByTestId('page-preview').locator('.slot-container').filter({ hasText: 'Unsere Reise' });
    await expect(edited).toHaveCount(1);

    await edited.click();
    await page.locator('select[title="Schriftart"]').selectOption('Playfair Display');
    await expect(edited.locator('[contenteditable]')).toHaveCSS('font-family', /Playfair Display/);
  });

  test('"Template ändern" und "Exportieren" navigieren', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    await page.getByRole('button', { name: /Template ändern/i }).click();
    await expect(page.getByText('Buch-Template auswählen')).toBeVisible({ timeout: 3000 });
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await expect(page.getByRole('heading', { name: 'Druckfertig exportieren' })).toBeVisible();
  });
});
