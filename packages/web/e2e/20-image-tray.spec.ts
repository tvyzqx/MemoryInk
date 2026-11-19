import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToEditStep, isolateTemplateLibrary } from './helpers.js';

test.describe('Ablage „Zum Einsetzen“', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-tray-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test.beforeEach(async ({ page }) => {
    await isolateTemplateLibrary(page);
  });

  test('herausgenommene Fotos landen in der Ablage, bis sie wieder eingesetzt sind', async ({ page }) => {
    // page 10 of this book (24 photos, A4 portrait) has four photos that are neither on the cover nor on the back cover
    await goToEditStep(page, tmpDir, 24);
    await page.locator('[data-page="10"]').click();
    await expect(page.getByTestId('page-preview').getByTestId('slot-image')).toHaveCount(4);
    await page.locator('.sidebar-right .template-card[title="Zwei Querformat"]').click();
    const slots = page.getByTestId('page-preview').locator('.slot-container');
    await expect(slots).toHaveCount(2);
    const tray = page.getByTestId('image-tray');
    for (const i of [0, 1]) {
      await expect(slots.nth(i).getByTestId('slot-image')).toHaveCount(1);
    }
    // two photos have no room in the new layout
    await expect(tray).toContainText('Zum Einsetzen (2)');
    await page.getByTestId('image-tray-clear').click();
    await expect(tray).toHaveCount(0);

    // take one photo out
    await slots.nth(0).click();
    await page.keyboard.press('Delete');
    await expect(tray).toBeVisible();
    await expect(tray).toContainText('Zum Einsetzen (1)');

    // place it again from the tray → tray gone
    await tray.locator('.image-thumbnail').first().dragTo(slots.nth(0));
    await expect(slots.nth(0).getByTestId('slot-image')).toHaveCount(1);
    await expect(tray).toHaveCount(0);

    // a layout with one slot keeps the first photo, the second goes to the tray
    await page.locator('.sidebar-right .template-card[title="Vollbild"]').click();
    await expect(slots).toHaveCount(1);
    await expect(slots.nth(0).getByTestId('slot-image')).toHaveCount(1);
    await expect(tray).toContainText('Zum Einsetzen (1)');

    // the tray survives a reload (auto-save, then reopen from the start screen)
    await page.waitForTimeout(800);
    await page.reload();
    await page.getByTestId('saved-projects').getByRole('button', { name: 'Öffnen' }).first().click();
    await page.locator('[data-page="10"]').click();
    await expect(page.getByTestId('image-tray')).toContainText('Zum Einsetzen (1)');

    // „Zurücklegen“ moves it to the available photos
    await page.getByTestId('image-tray-clear').click();
    await expect(page.getByTestId('image-tray')).toHaveCount(0);
    await expect(page.locator('.sidebar-right')).toContainText(/Verfügbare Bilder \([1-9]/);
  });
});
