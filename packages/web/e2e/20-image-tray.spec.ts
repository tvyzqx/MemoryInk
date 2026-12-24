import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { chooseLayout, goToEditStep, isolateTemplateLibrary, openDistribute, openSidebarTab } from './helpers.js';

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
    await chooseLayout(page, 'two-landscape');
    const slots = page.getByTestId('page-preview').locator('.slot-container');
    await expect(slots).toHaveCount(2);
    const tray = page.getByTestId('image-tray');
    for (const i of [0, 1]) {
      await expect(slots.nth(i).getByTestId('slot-image')).toHaveCount(1);
    }
    // two photos have no room in the new layout
    await expect(tray).toContainText('Zum Einsetzen (2)');
    await openSidebarTab(page, 'photos');
    await page.getByTestId('image-tray-clear').click();
    await expect(tray).toHaveCount(0);

    // take one photo out
    await slots.nth(0).click();
    await page.keyboard.press('Delete');
    await openSidebarTab(page, 'photos');
    await expect(tray).toBeVisible();
    await expect(tray).toContainText('Zum Einsetzen (1)');

    // place it again from the tray → tray gone
    await openSidebarTab(page, 'photos');
    await tray.locator('.image-thumbnail').first().dragTo(slots.nth(0));
    await expect(slots.nth(0).getByTestId('slot-image')).toHaveCount(1);
    await expect(tray).toHaveCount(0);

    // a layout with one slot keeps the first photo, the second goes to the tray
    await chooseLayout(page, 'full-bleed');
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
    await openSidebarTab(page, 'photos');
    await page.getByTestId('image-tray-clear').click();
    await expect(page.getByTestId('image-tray')).toHaveCount(0);
    await expect(page.locator('.sidebar-right')).toContainText(/Verfügbare Bilder \([1-9]/);
  });

  test('Fotos verteilen sich beim Layoutwechsel und per Knopf automatisch', async ({ page }) => {
    await goToEditStep(page, tmpDir, 24);
    await page.locator('[data-page="10"]').click();
    const preview = page.getByTestId('page-preview');
    const tray = page.getByTestId('image-tray');
    const card = (id: string) => page.locator(`.sidebar-right .template-card[data-template-id="${id}"]`);
    await expect(preview.getByTestId('slot-image')).toHaveCount(4);
    // the layouts with four image slots match the photos of the page
    await expect(card('grid-2x2')).toHaveClass(/selected/);
    await expect(card('one-top-three-bottom')).toHaveAttribute('data-fits', 'true');
    await expect(card('two-landscape')).not.toHaveAttribute('data-fits', 'true');

    // fewer slots: two photos to the tray; back to four slots: they come back from the tray
    await chooseLayout(page, 'two-landscape');
    await expect(tray).toContainText('Zum Einsetzen (2)');
    await chooseLayout(page, 'grid-2x2');
    await expect(preview.getByTestId('slot-image')).toHaveCount(4);
    await expect(tray).toHaveCount(0);

    // photos no longer in the book fill free slots on request
    await chooseLayout(page, 'two-landscape');
    await openSidebarTab(page, 'photos');
    await page.getByTestId('image-tray-clear').click();
    await expect(page.getByTestId('append-unused')).toContainText('(2)');
    await preview.locator('.slot-container').nth(0).click();
    await page.keyboard.press('Delete');
    await expect(tray).toContainText('Zum Einsetzen (1)');
    await expect(page.getByTestId('fill-page')).toContainText('(1)');
    await openSidebarTab(page, 'photos');
    await page.getByTestId('fill-page').click();
    await expect(preview.getByTestId('slot-image')).toHaveCount(2);
    await expect(tray).toHaveCount(0);
    await expect(page.getByTestId('distribute-panel')).toContainText('1 Foto eingesetzt.');
    await expect(page.getByTestId('fill-page')).toHaveCount(0);

    // the two photos left over get new pages at the end
    const pages = await page.locator('[data-page]').count();
    await openDistribute(page);
    await page.getByTestId('append-unused').click();
    // the template choice is the book layout's (one or two pages for two photos)
    await expect(page.getByTestId('distribute-panel')).toContainText(/[12] neue Seiten? angehängt\./);
    expect(await page.locator('[data-page]').count()).toBeGreaterThan(pages);
    await expect(preview.getByTestId('slot-image').first()).toBeVisible();
    await expect(page.getByTestId('append-unused')).toBeDisabled();

    // reflow from page 10 on: every photo stays in the book
    await page.locator('[data-page="10"]').click();
    await page.getByTestId('reflow-from-page').click();
    await expect(page.getByTestId('distribute-panel')).toContainText('neu verteilt');
    await expect(page.getByTestId('append-unused')).toBeDisabled();
    await expect(tray).toHaveCount(0);
  });
});
