import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToEditStep } from './helpers.js';

test.describe('Text-Toolbar und Hilfslinien', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-guides-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('vertikale Ausrichtung und Zeilenabstand', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    await page.locator('[data-page="1"]').click(); // title page
    const preview = page.getByTestId('page-preview');
    await preview.locator('.slot-container').filter({ hasText: 'Doppelklick' }).first().dblclick();
    await page.keyboard.type('Zeile eins');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('Zeile zwei');
    await preview.click({ position: { x: 3, y: 3 } });
    const slot = preview.locator('.slot-container').filter({ hasText: 'Zeile eins' });
    await slot.click();
    const text = slot.locator('[contenteditable]');

    await page.getByRole('button', { name: 'Unten ausrichten' }).click();
    // newer Chromium reports flex-end/flex-start as flow-end/flow-start
    await expect(text).toHaveCSS('align-items', /^(flex|flow)-end$/);
    await expect(page.getByRole('button', { name: 'Unten ausrichten' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Oben ausrichten' }).click();
    await expect(text).toHaveCSS('align-items', /^(flex|flow)-start$/);

    const fontSize = parseFloat(await text.evaluate((el) => getComputedStyle(el).fontSize));
    await page.getByLabel('Zeilenabstand').selectOption('2');
    await expect
      .poll(async () => parseFloat(await text.evaluate((el) => getComputedStyle(el).lineHeight)))
      .toBeCloseTo(fontSize * 2, 0);

    // undo restores the previous line height
    await page.getByTitle(/Rückgängig/i).click();
    await expect
      .poll(async () => parseFloat(await text.evaluate((el) => getComputedStyle(el).lineHeight)))
      .toBeCloseTo(fontSize * 1.4, 0);
  });

  test('Beschnitt und Sicherheitsabstand ein- und ausblenden', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    const preview = page.getByTestId('page-preview');
    const toggle = page.getByRole('button', { name: 'Hilfslinien' });
    await expect(preview.getByTestId('page-guides')).toHaveCount(0);

    await page.locator('[data-page="1"]').click();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const safe = preview.getByTestId('guide-safe');
    const bleed = preview.getByTestId('guide-bleed');
    await expect(safe).toBeVisible();
    await expect(preview.getByText(/Beschnitt 3 mm/)).toBeAttached();
    await expect(preview.getByText(/Sicherheitsabstand 5 mm/)).toBeAttached();

    // A4 page (210 mm wide): safety margin 5 mm inside, bleed 3 mm outside; page 1 is bound on
    // the left: there the calculated binding margin applies (5 + 4 mm hardcover + book block)
    const page_ = (await preview.boundingBox())!;
    const s = (await safe.boundingBox())!;
    const b = (await bleed.boundingBox())!;
    const pxPerMm = page_.width / 210;
    expect(page_.x + page_.width - (s.x + s.width)).toBeCloseTo(5 * pxPerMm, 0);
    expect(s.y - page_.y).toBeCloseTo(5 * pxPerMm, 0);
    const gutter = Number((await preview.getByText(/Bund [\d,.]+ mm/).first().textContent())!.match(/Bund ([\d,.]+) mm/)![1]!.replace(',', '.'));
    expect(gutter).toBeGreaterThanOrEqual(9);
    expect(s.x - page_.x).toBeCloseTo(gutter * pxPerMm, 0);
    expect(page_.x - b.x).toBeCloseTo(3 * pxPerMm, 0);
    expect(b.width).toBeCloseTo(216 * pxPerMm, 0);

    // setting survives a reload (view option, not part of the project)
    const stored = await page.evaluate(() => localStorage.getItem('memoryink:view'));
    expect(JSON.parse(stored!)).toEqual({ showGuides: true });

    // keyboard shortcut G
    await page.locator('body').press('g');
    await expect(preview.getByTestId('page-guides')).toHaveCount(0);
    await page.locator('body').press('g');
    await expect(preview.getByTestId('page-guides')).toHaveCount(1);
  });

  test('Cover: kein Beschnitt an der Rückenseite', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    await page.getByRole('button', { name: 'Hilfslinien' }).click();
    await page.locator('[data-page="cover"]').click(); // front cover
    const preview = page.getByTestId('page-preview');
    const p = (await preview.boundingBox())!;
    const b = (await preview.getByTestId('guide-bleed').boundingBox())!;
    expect(Math.abs(b.x - p.x)).toBeLessThan(1.5); // spine side (left) does not bleed
    expect(b.x + b.width).toBeGreaterThan(p.x + p.width + 2);
    await expect(preview.locator('.page-guide-spine-left')).toHaveCount(1);
  });
});
