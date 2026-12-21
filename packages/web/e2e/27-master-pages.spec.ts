import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToEditStep, isolateTemplateLibrary } from './helpers.js';

test.describe('Masterseiten', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-master-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('Seitenzahl, Titel, Hintergrund, Bereich und Ausnahme', async ({ page }) => {
    await isolateTemplateLibrary(page);
    await goToEditStep(page, tmpDir, 12);
    const sidebar = page.locator('.sidebar').first();
    const preview = page.getByTestId('page-preview');
    await sidebar.locator('[data-page="1"]').click();
    await page.getByTestId('open-masters').click();
    const dialog = page.getByTestId('master-dialog');
    await dialog.getByTestId('master-add').click();
    await dialog.getByTestId('master-range').selectOption('range');
    await dialog.getByTestId('master-from').fill('2');
    await dialog.getByTestId('master-booktitle').check();
    await dialog.getByTestId('master-title-text').fill('Unser Jahr');
    await dialog.getByTestId('master-pick-image').click();
    await dialog.getByTestId('master-images').locator('.image-thumbnail').first().click();
    await expect(dialog.getByTestId('master-fade')).toHaveValue('70');
    await expect(dialog.getByTestId('master-preview').getByTestId('master-image')).toHaveCount(2);
    await expect(dialog.getByTestId('master-tab')).toContainText('ab Seite 2');
    // Delete must not reach the page behind the dialog
    await dialog.getByTestId('master-tab').focus();
    await page.keyboard.press('Delete');
    await dialog.getByTestId('master-close').click();
    await expect(dialog).toHaveCount(0);

    // page 1 is outside the range
    await expect(preview.getByTestId('master-layer')).toHaveCount(0);
    // a layout with margins: number and title show; full page photo: hidden
    await sidebar.locator('[data-page="3"]').click();
    await page.locator('.sidebar-right .template-card[data-template-id="center-focus"]').click();
    await expect(preview.getByTestId('master-pageNumber')).toHaveText('3');
    await expect(preview.getByTestId('master-bookTitle')).toHaveText('Unser Jahr');
    await expect(preview.getByTestId('master-image')).toHaveCount(1);
    await expect(sidebar.locator('[data-page="3"]').getByTestId('master-layer')).toHaveCount(1);
    await page.locator('.sidebar-right .template-card[data-template-id="full-bleed"]').click();
    await expect(preview.getByTestId('master-pageNumber')).toHaveCount(0);
    await page.locator('.sidebar-right .template-card[data-template-id="center-focus"]').click();

    // exception for this page
    await page.getByTestId('page-master').selectOption('none');
    await expect(preview.getByTestId('master-layer')).toHaveCount(0);
    await page.getByTestId('page-master').selectOption('auto');
    await expect(preview.getByTestId('master-pageNumber')).toHaveText('3');

    // new pages get it by themselves; the book preview shows it; it survives a reload
    await page.getByRole('button', { name: '+ Seite hinzufügen' }).click();
    await expect(preview.getByTestId('master-layer')).toHaveCount(1);
    await page.getByTestId('open-book-preview').click();
    await expect(page.locator('.book-preview').getByTestId('master-layer').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
    await page.reload();
    await page.getByTestId('saved-projects').getByRole('button', { name: 'Öffnen' }).first().click();
    await sidebar.locator('[data-page="3"]').click();
    await expect(preview.getByTestId('master-pageNumber')).toHaveText('3');
  });
});
