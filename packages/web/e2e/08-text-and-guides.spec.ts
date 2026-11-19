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

  test('Hardcover-Umschlag: Deckel in Druckgröße, Einschlag der Druckerei, Abstand zum Rücken', async ({ page }) => {
    await goToEditStep(page, tmpDir);
    await page.getByRole('button', { name: 'Hilfslinien' }).click();
    await page.locator('[data-page="cover"]').click();
    const preview = page.getByTestId('page-preview');

    // default preset: board 215 × 302 mm (page + 5 mm), wrap 15 mm all around except the spine side
    const p = (await preview.boundingBox())!;
    expect(p.height / p.width).toBeCloseTo(302 / 215, 2);
    await expect(preview.getByText('Einschlag 15 mm (Druckerei-Vorgabe)')).toBeAttached();
    const pxPerMm = p.width / 215;
    const b = (await preview.getByTestId('guide-bleed').boundingBox())!;
    expect(b.x + b.width - (p.x + p.width)).toBeCloseTo(15 * pxPerMm, 0);
    expect(p.y - b.y).toBeCloseTo(15 * pxPerMm, 0);
    // spine side: edge margin + spine tolerance (10 %, rounded up to 0.5 mm)
    const label = (await preview.getByTestId('guide-safe').textContent())!;
    const spineSafe = Number(label.match(/Rücken ([\d,]+) mm/)![1]!.replace(',', '.'));
    expect(spineSafe).toBeGreaterThan(5);
    const s = (await preview.getByTestId('guide-safe').boundingBox())!;
    expect(s.x - p.x).toBeCloseTo(spineSafe * pxPerMm, 0);
    expect(p.x + p.width - (s.x + s.width)).toBeCloseTo(5 * pxPerMm, 0);

    // another print service: own wrap and board values in the export step → guides follow
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await page.locator('#export-wrap').fill('20');
    await page.locator('#export-board').fill('0');
    await expect(page.getByTestId('export-cover-wrap')).toContainText('20 mm (eigener Wert)');
    await page.getByRole('button', { name: /Zurück/ }).click();
    await page.locator('[data-page="cover"]').click();
    await expect(preview.getByText('Einschlag 20 mm (eigener Wert)')).toBeAttached();
    const p2 = (await preview.boundingBox())!;
    expect(p2.height / p2.width).toBeCloseTo(297 / 210, 2);

    // spread view: spine true to scale between back and front panel
    await page.getByRole('button', { name: 'Doppelseite' }).click();
    const spine = (await page.getByTestId('spread-spine').boundingBox())!;
    const front = (await page.getByTestId('page-preview').boundingBox())!;
    const spineMm = Number((await page.getByTestId('spread-spine').getAttribute('title'))!.match(/([\d,]+) mm/)![1]!.replace(',', '.'));
    expect(spine.width / front.width).toBeCloseTo(spineMm / 210, 1);
  });
});
