import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToEditStep, openSidebarTab } from './helpers.js';

test.describe('Doppelseiten-Ansicht', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-spread-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('zeigt linke und rechte Seite nebeneinander wie im gebundenen Buch', async ({ page }) => {
    await goToEditStep(page, tmpDir, 5);
    const toggle = page.getByRole('button', { name: 'Doppelseite' });
    await expect(page.getByTestId('page-spread')).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const spread = page.getByTestId('page-spread');
    await expect(spread).toBeVisible();

    // page 1 is a right-hand page, the left side stays empty
    await page.locator('[data-page="1"]').click();
    await expect(spread.getByTestId('spread-empty-left')).toBeVisible();
    await expect(page.getByTestId('page-preview')).toHaveAttribute('data-selection', '1');

    // pages 2 | 3 side by side, same size, left one first
    await page.locator('[data-page="2"]').click();
    const selected = page.getByTestId('page-preview');
    const facing = page.getByTestId('page-preview-facing');
    await expect(selected).toHaveAttribute('data-selection', '2');
    await expect(facing).toHaveAttribute('data-selection', '3');
    const a = (await selected.boundingBox())!;
    const b = (await facing.boundingBox())!;
    expect(a.x).toBeLessThan(b.x);
    expect(Math.abs(a.width - b.width)).toBeLessThan(1);
    expect(Math.abs(a.y - b.y)).toBeLessThan(1);
    expect(a.height / a.width).toBeCloseTo(297 / 210, 1); // A4 portrait: page proportions kept

    // clicking the facing page selects it
    await facing.click({ position: { x: 5, y: 5 } });
    await expect(page.getByText(/Seite 3 von/)).toBeVisible();
    await expect(page.getByTestId('page-preview')).toHaveAttribute('data-selection', '3');
    await expect(page.locator('[data-page="3"]')).toHaveClass(/selected/);
  });

  test('Umschlag als Rückseite | Rücken | Vorderseite', async ({ page }) => {
    await goToEditStep(page, tmpDir, 3);
    // remove the back cover of the built-in book template first
    await page.locator('[data-page="back"]').click();
    await page.getByTestId('remove-back-cover').click();
    await page.getByRole('button', { name: 'Doppelseite' }).click();
    await page.locator('[data-page="cover"]').click();
    const spread = page.getByTestId('page-spread');
    await expect(spread.getByTitle('Buchrücken')).toBeVisible();
    await expect(page.getByTestId('page-preview')).toHaveAttribute('data-selection', '0');

    // back cover not designed yet → button on the left
    await spread.getByRole('button', { name: '+ Rückseite gestalten' }).click();
    await expect(page.getByTestId('page-preview')).toHaveAttribute('data-selection', '-1');
    await expect(page.getByTestId('page-preview-facing')).toHaveAttribute('data-selection', '0');
    const back = (await page.getByTestId('page-preview').boundingBox())!;
    const front = (await page.getByTestId('page-preview-facing').boundingBox())!;
    expect(back.x).toBeLessThan(front.x);
  });

  test('Text auf der gegenüberliegenden Seite bearbeiten', async ({ page }) => {
    await goToEditStep(page, tmpDir, 5);
    await page.getByRole('button', { name: 'Doppelseite' }).click();
    // spread 2 | 3: give page 3 a layout with a caption, then go back to page 2
    await page.locator('[data-page="3"]').click();
    await openSidebarTab(page, 'layout');
    await page.locator('[title="Bild + Beschriftung"]').first().click(); // templates/pages/image-with-caption.json
    await page.locator('[data-page="2"]').click();
    await expect(page.getByTestId('page-preview')).toHaveAttribute('data-selection', '2');
    const facing = page.getByTestId('page-preview-facing');
    await expect(facing).toHaveAttribute('data-selection', '3');
    const textSlot = facing.locator('.slot-container').filter({ hasText: 'Doppelklick' }).first();
    await textSlot.dblclick();
    await page.keyboard.type('Rechte Seite');
    await page.getByTestId('page-preview').click({ position: { x: 3, y: 3 } });
    await expect(page.getByTestId('page-preview').getByText('Rechte Seite')).toBeVisible();
    await expect(page.getByTestId('page-preview')).toHaveAttribute('data-selection', '3');
  });

  test('Ansicht bleibt gespeichert und lässt sich mit D umschalten', async ({ page }) => {
    await goToEditStep(page, tmpDir, 3);
    await page.locator('body').press('d');
    await expect(page.getByTestId('page-spread')).toBeVisible();
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem('memoryink:view')))!)).toMatchObject({ showSpreads: true });
    await page.locator('body').press('d');
    await expect(page.getByTestId('page-spread')).toHaveCount(0);
  });
});
