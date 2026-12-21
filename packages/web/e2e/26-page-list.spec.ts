import { test, expect, type Locator, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToEditStep, isolateTemplateLibrary } from './helpers.js';

const pages = (root: Page | Locator) => root.locator('.page-thumbnail[data-page]:not([data-page="cover"]):not([data-page="back"])');

/** Drag with real mouse moves; `y`/`x`: where on the target (0–1) */
async function dragPage(page: Page, from: Locator, to: Locator, at: { x: number; y: number }, drop = true) {
  const a = (await from.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 8, a.y + a.height / 2 + 8, { steps: 3 });
  const b = (await to.boundingBox())!;
  await page.mouse.move(b.x + b.width * at.x, b.y + b.height * at.y, { steps: 8 });
  if (drop) await page.mouse.up();
}

test.describe('Seitenleiste und Seitenübersicht', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-pages-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test.beforeEach(async ({ page }) => {
    await isolateTemplateLibrary(page);
    await goToEditStep(page, tmpDir, 24);
  });

  test('löschen, duplizieren und einfügen ohne zu scrollen', async ({ page }) => {
    const sidebar = page.locator('.sidebar').first();
    const count = await pages(sidebar).count();
    expect(count).toBeGreaterThan(6);
    await sidebar.locator('[data-page="5"]').click();
    // the buttons stay in view while the pages scroll
    await expect(page.getByTestId('delete-page')).toBeInViewport();
    await expect(page.getByRole('button', { name: '+ Seite hinzufügen' })).toBeInViewport();

    await sidebar.locator('[data-page="3"]').hover();
    await sidebar.locator('[data-page="3"]').getByTestId('thumb-delete').click();
    await expect(pages(sidebar)).toHaveCount(count - 1);
    // the selected page is still selected (one number lower)
    await expect(sidebar.locator('[data-page="4"]')).toHaveClass(/selected/);

    await sidebar.locator('[data-page="2"]').hover();
    await sidebar.locator('[data-page="2"]').getByTestId('thumb-duplicate').click();
    await expect(pages(sidebar)).toHaveCount(count);
    await expect(sidebar.locator('[data-page="3"]')).toHaveClass(/selected/);

    // „+“ between page 1 and 2
    await sidebar.locator('[data-testid="insert-page"][data-position="1"]').click();
    await expect(pages(sidebar)).toHaveCount(count + 1);
    await expect(sidebar.locator('[data-page="2"]')).toHaveClass(/selected/);
    await expect(page.getByTestId('page-preview').getByTestId('slot-image')).toHaveCount(0);

    // the button adds after the selected page
    await page.getByRole('button', { name: '+ Seite hinzufügen' }).click();
    await expect(sidebar.locator('[data-page="3"]')).toHaveClass(/selected/);
    for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z');
    await expect(pages(sidebar)).toHaveCount(count);
  });

  test('ziehen: Einfügemarke, Mitscrollen am Rand', async ({ page }) => {
    const sidebar = page.locator('.sidebar').first();
    await sidebar.locator('[data-page="2"]').getByTestId('thumb-duplicate').click({ force: true });
    // mark the page to follow it: its colour
    await page.getByTestId('page-color').fill('#336699');
    const colored = sidebar.locator('.page-thumbnail', { has: page.locator('.page-miniature[style*="rgb(51, 102, 153)"]') });
    await expect(colored).toHaveAttribute('data-page', '3');

    await dragPage(page, sidebar.locator('[data-page="3"]'), sidebar.locator('[data-page="2"]'), { x: 0.5, y: 0.2 }, false);
    await expect(sidebar.locator('.page-item.drop-before')).toHaveCount(1);
    await expect(sidebar.locator('.page-item.drop-before [data-page]')).toHaveAttribute('data-page', '2');
    await page.mouse.up();
    await expect(colored).toHaveAttribute('data-page', '2');
    await expect(colored).toHaveClass(/selected/);
    await expect(sidebar.locator('.page-item.drop-before')).toHaveCount(0);

    // released over the fixed buttons above the list: the uppermost visible page counts
    await colored.evaluate((el) => el.closest('.sidebar')!.scrollBy(0, el.getBoundingClientRect().top - 300));
    await dragPage(page, colored, page.getByTestId('open-page-overview'), { x: 0.5, y: 0.5 }, false);
    // a resting pointer keeps sending dragover in a real browser, here a small move does
    const button = (await page.getByTestId('open-page-overview').boundingBox())!;
    await page.mouse.move(button.x + button.width / 2 + 4, button.y + button.height / 2, { steps: 3 });
    // scrolls up to the cover meanwhile
    await expect.poll(() => sidebar.evaluate((el) => el.scrollTop)).toBe(0);
    await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2, { steps: 3 });
    await page.mouse.up();
    await expect(colored).toHaveAttribute('data-page', '1');

    // to the end of the book: hold at the lower edge, the list scrolls along
    const last = await pages(sidebar).count();
    const from = (await colored.boundingBox())!;
    const box = (await sidebar.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 60, { steps: 6 });
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 10, { steps: 6 });
    await expect(sidebar.locator(`[data-page="${last}"]`)).toBeInViewport({ timeout: 15_000 });
    await expect
      .poll(() => sidebar.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)), { timeout: 15_000 })
      .toBeLessThanOrEqual(1);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 24, { steps: 3 });
    await page.mouse.up();
    await expect(colored).toHaveAttribute('data-page', String(last));
  });

  test('Übersicht: verschieben, löschen, Seite öffnen', async ({ page }) => {
    await page.locator('.sidebar [data-page="4"]').click();
    await page.getByTestId('page-color').fill('#336699');
    await page.getByTestId('open-page-overview').click();
    const overview = page.getByTestId('page-overview');
    await expect(overview).toBeVisible();
    const count = await pages(overview).count();
    const colored = overview.locator('.page-thumbnail', { has: page.locator('.page-miniature[style*="rgb(51, 102, 153)"]') });

    await dragPage(page, overview.locator('[data-page="4"]'), overview.locator('[data-page="1"]'), { x: 0.2, y: 0.5 });
    await expect(colored).toHaveAttribute('data-page', '1');
    await overview.getByTestId('move-page-forward').click();
    await expect(colored).toHaveAttribute('data-page', '2');

    // Delete must not reach the editor behind the overview
    await page.keyboard.press('Delete');
    await expect(pages(overview)).toHaveCount(count);
    await overview.getByTestId('delete-page').click();
    await expect(colored).toHaveCount(0);
    await expect(pages(overview)).toHaveCount(count - 1);
    await page.keyboard.press('Control+z');
    await expect(pages(overview)).toHaveCount(count);

    await overview.locator('[data-page="6"]').dblclick();
    await expect(overview).toHaveCount(0);
    await expect(page.getByTestId('editor-page-title')).toContainText('Seite 6 von');
  });

  test('Seite 1 links und kein Beschnitt am Bund: Export, Doppelseite, Hilfslinien', async ({ page }) => {
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    const size = page.getByTestId('export-content-file-size');
    const width = async () => Number(/([\d,]+) × /.exec((await size.textContent()) ?? '')![1]!.replace(',', '.'));
    const before = await width();
    await page.getByTestId('export-side').selectOption('left');
    await expect(page.getByTestId('export-sides-hint')).toContainText('Seite 1 liegt links');
    await page.getByTestId('export-binding-bleed').selectOption('none');
    await expect(size).toContainText('am Bund keiner');
    const bleed = Number(await page.getByTestId('export-bleed').inputValue());
    expect(await width()).toBeCloseTo(before - bleed, 1);

    await page.locator('.sidebar').first().locator('[data-page="1"]').click();
    await page.getByRole('button', { name: 'Hilfslinien' }).click();
    // a left-hand page is bound on the right and has no bleed there
    await expect(page.getByTestId('guide-safe')).toHaveAttribute('data-gutter-side', 'right');
    const guide = (await page.getByTestId('guide-bleed').boundingBox())!;
    const sheet = (await page.getByTestId('page-preview').boundingBox())!;
    expect(guide.x).toBeLessThan(sheet.x - 1);
    expect(guide.x + guide.width).toBeLessThanOrEqual(sheet.x + sheet.width + 1);
    // facing pages 1 | 2
    await page.getByRole('button', { name: 'Doppelseite' }).click();
    await expect(page.getByTestId('page-preview-facing')).toHaveAttribute('data-selection', '2');
  });
});
