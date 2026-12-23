import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToEditStep } from './helpers.js';

test.describe('Blättervorschau und Korrekturabzug', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-preview-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('durch das Buch blättern, Seite im Editor öffnen', async ({ page }) => {
    await goToEditStep(page, tmpDir, 4);
    const pageCount = Number((await page.getByText(/Seiten \(\d+\)/).textContent())!.match(/\d+/)![0]) - 1;

    await page.getByTestId('open-book-preview').click();
    const preview = page.getByTestId('book-preview');
    await expect(preview).toBeVisible();
    // the editor's page 1 is selected → the preview starts at the spread containing it
    await page.getByTestId('book-preview-close').click();
    await page.locator('[data-page="cover"]').click();
    await page.keyboard.press('b');
    await expect(page.getByTestId('book-preview-label')).toContainText('Umschlag');
    // cover: the built-in book template designs the back cover → back and front
    await expect(preview.getByTestId('book-preview-page')).toHaveCount(2);

    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('book-preview-label')).toContainText('Seite 1');
    await expect(preview.getByTestId('book-preview-page')).toHaveCount(1);
    // images are shown like in the editor
    await expect(preview.getByTestId('slot-image').first()).toBeVisible();

    if (pageCount >= 3) {
      await page.getByTestId('book-preview-next').click();
      await expect(page.getByTestId('book-preview-label')).toContainText('Seiten 2–3');
      await expect(preview.getByTestId('book-preview-page')).toHaveCount(2);
    }
    // editor shortcuts do not react while the preview is open
    await page.keyboard.press('g');
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    await expect(page.getByTestId('page-guides')).toHaveCount(0);

    // clicking a page opens it in the editor
    await page.keyboard.press('b');
    await page.keyboard.press('End');
    const last = preview.locator('.book-preview-open').last();
    const selection = await last.getByTestId('book-preview-page').getAttribute('data-selection');
    await last.click();
    await expect(preview).toHaveCount(0);
    await expect(page.getByText(new RegExp(`Seite ${selection} von`))).toBeVisible();
  });

  test('Korrekturabzug als PDF', async ({ page }) => {
    test.skip(!process.env.E2E_API, 'Export benötigt laufende API (E2E_API=1)');
    await goToEditStep(page, tmpDir, 2);
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await page.getByRole('button', { name: 'Auf dem Server' }).click();
    await page.getByTestId('export-proof').click();
    const result = page.getByTestId('export-result');
    await expect(result).toBeVisible({ timeout: 120_000 });
    await expect(result).toContainText('Korrekturabzug erstellt');
    const link = result.getByRole('link', { name: /Korrekturabzug/ });
    await expect(link).toBeVisible();
    await expect(result.getByRole('link', { name: /Innenteil/ })).toHaveCount(0);

    const href = await link.getAttribute('href');
    const res = await page.request.get(href!);
    expect(res.status()).toBe(200);
    const body = await res.body();
    expect(body.subarray(0, 5).toString()).toBe('%PDF-');
  });
});
