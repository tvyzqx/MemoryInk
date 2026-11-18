import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToEditStep } from './helpers.js';

test.describe('Prüfung, Ränder und Beschnitt', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-preflight-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('Live-Prüfung: Bund einstellen, Hinweis anklicken springt zur Seite', async ({ page }) => {
    await goToEditStep(page, tmpDir, 2);
    await page.locator('[data-page="1"]').click();
    const preview = page.getByTestId('page-preview');
    await preview.locator('.slot-container').filter({ hasText: 'Doppelklick' }).first().dblclick();
    await page.keyboard.type('Unsere Reise');
    await preview.click({ position: { x: 3, y: 3 } });

    await page.getByRole('button', { name: 'Exportieren →' }).click();
    const live = page.getByTestId('live-preflight');
    await expect(live).toBeVisible();
    await expect(live.locator('[data-code="TEXT_IN_GUTTER"]')).toHaveCount(0);

    // a very wide binding margin catches the title text of page 1
    await page.getByTestId('export-gutter').fill('40');
    const gutter = live.locator('[data-code="TEXT_IN_GUTTER"]').first();
    await expect(gutter).toContainText('40 mm am Bund');
    await gutter.getByTestId('issue-goto').first().click();
    await expect(page.getByText(/Seite 1 von/)).toBeVisible();

    // the editor guides show the binding on the left of page 1 and mark the text
    await page.getByRole('button', { name: 'Hilfslinien' }).click();
    await expect(preview.getByTestId('guide-gutter')).toHaveAttribute('class', /page-guide-gutter-left/);
    await expect(preview.getByText(/Bund 40 mm/)).toBeAttached();
    await expect(preview.locator('.slot-container[data-unsafe="gutter"]').first()).toBeVisible();

    // back to the export: clearing the field returns to the calculated value
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await page.getByTestId('export-gutter').fill('');
    await expect(page.getByTestId('export-gutter')).toHaveAttribute('placeholder', /berechnet/);
    await expect(live.locator('[data-code="TEXT_IN_GUTTER"]')).toHaveCount(0);
  });

  test('Beschnitt einstellen und Druckerei-Vorgabe übernehmen', async ({ page }) => {
    await goToEditStep(page, tmpDir, 1);
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    const bleed = page.getByTestId('export-bleed');

    await bleed.fill('4.5');
    await expect(page.getByText(/Beschnitt 4.5 mm/)).toBeVisible();

    // dm expects 2 mm: selecting the preset applies it
    await page.locator('#export-preset').selectOption('dm-fotobuch');
    await expect(bleed).toHaveValue('2');
    await expect(page.getByTestId('bleed-preset-hint')).toHaveCount(0);
    await bleed.fill('3');
    await expect(page.getByTestId('bleed-preset-hint')).toContainText('2 mm');
    await page.getByTestId('bleed-preset-hint').getByRole('button', { name: 'Übernehmen' }).click();
    await expect(bleed).toHaveValue('2');

    // the guides in the editor use the new bleed
    await page.getByRole('button', { name: '← Zurück' }).click();
    await page.getByRole('button', { name: 'Hilfslinien' }).click();
    await expect(page.getByTestId('page-preview').getByText('Beschnitt 2 mm')).toBeAttached();
  });

  test('Textüberlauf wird im Editor rot markiert', async ({ page }) => {
    await goToEditStep(page, tmpDir, 1);
    await page.locator('[data-page="1"]').click();
    const preview = page.getByTestId('page-preview');
    const slot = preview.locator('.slot-container').filter({ hasText: 'Doppelklick' }).first();
    await slot.dblclick();
    await page.keyboard.type('Ein viel zu langer Titel, der niemals in diese eine Zeile passt. '.repeat(6));
    await preview.click({ position: { x: 3, y: 3 } });
    await expect(preview.locator('.slot-container.slot-overflow')).toHaveCount(1);
    await expect(preview.locator('.slot-container.slot-overflow')).toHaveAttribute('title', /abgeschnitten/);

    await page.keyboard.press('Control+z');
    await expect(preview.locator('.slot-container.slot-overflow')).toHaveCount(0);
  });
});
