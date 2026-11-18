import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToTemplateStep, isolateTemplateLibrary } from './helpers.js';

test.describe('Eigene Buch-Templates', () => {
  test.beforeEach(async ({ page }) => {
    await isolateTemplateLibrary(page);
  });

  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-books-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('anlegen, Layout erzeugen, aus dem Projekt übernehmen, exportieren und importieren', async ({ page }) => {
    page.on('dialog', (d) => d.accept());
    await goToTemplateStep(page, tmpDir, 5);

    // a built-in book template opens as a copy
    await page.locator('.template-card', { hasText: 'Reise Klassik' }).getByRole('button', { name: 'Anpassen' }).click();
    const editor = page.getByTestId('book-template-editor');
    await expect(editor).toBeVisible();
    await expect(page.getByTestId('book-template-name')).toHaveValue('Reise Klassik (Kopie)');
    await expect(page.getByTestId('book-template-sequence-item')).toHaveCount(9);
    await expect(page.getByTestId('book-template-dirty')).toBeVisible();

    // start a new one instead
    await page.getByRole('button', { name: 'Neues Buch-Template' }).click();
    await expect(page.getByTestId('book-template-sequence-item')).toHaveCount(0);
    await page.getByTestId('book-template-name').fill('Mein Querformat');
    await page.getByTestId('book-template-format').selectOption('297 × 210 mm');
    await expect(page.getByTestId('book-template-width')).toHaveValue('297');

    const palette = page.getByTestId('book-template-palette-item');
    await palette.filter({ hasText: 'Text + Bild' }).click();
    await palette.filter({ hasText: 'Zwei Querformat' }).click();
    await palette.filter({ hasText: '2x2 Raster' }).click();
    const rows = page.getByTestId('book-template-sequence-item');
    await expect(rows).toHaveCount(3);
    // first entry once, the 2x2 grid before the two landscapes
    await rows.nth(0).getByRole('combobox').selectOption('once');
    await rows.nth(2).getByTitle('Nach oben').click();
    await expect(rows.nth(1)).toContainText('2x2 Raster');
    await expect(page.getByTestId('book-template-summary')).toContainText('1 feste Seite(n), 2 automatische(s) Layout(s)');

    // cover: full-bleed
    await page.getByTestId('book-template-pick-cover').click();
    await palette.filter({ hasText: 'Vollbild' }).click();
    await expect(page.getByTestId('book-template-cover')).toContainText('Vollbild');

    await page.getByTestId('book-template-save').click();
    await expect(page.getByRole('status')).toContainText('Gespeichert');
    await expect(page.getByTestId('book-template-library-item')).toHaveCount(1);

    // export as JSON
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('book-template-export').click()]);
    const exported = path.join(tmpDir, 'book.json');
    await download.saveAs(exported);
    const bundle = JSON.parse(fs.readFileSync(exported, 'utf-8'));
    expect(bundle.format).toBe('memoryink-book-template');
    expect(bundle.bookTemplate).toMatchObject({
      name: 'Mein Querformat',
      defaultSize: { width: 297, height: 210 },
      coverTemplateId: 'full-bleed',
      pageSequence: [
        { templateId: 'text-left-image-right', repeat: 'once' },
        { templateId: 'grid-2x2', repeat: 'auto' },
        { templateId: 'two-landscape', repeat: 'auto' },
      ],
    });

    // back: the own book template is selected, generate the layout with it
    await page.getByRole('button', { name: '← Zurück' }).click();
    const own = page.getByTestId('own-book-template-card');
    await expect(own).toHaveCount(1);
    await expect(own).toHaveClass(/selected/);
    await expect(own).toContainText('297x210mm');
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(page.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 5000 });
    await page.locator('[data-page="1"]').click();
    await expect(page.locator('.sidebar-right .template-card.selected')).toHaveAttribute('title', 'Text + Bild');

    // the project as a starting point
    await page.getByRole('button', { name: '← Template ändern' }).click();
    await own.getByRole('button', { name: 'Bearbeiten' }).click();
    await expect(page.getByTestId('book-template-name')).toHaveValue('Mein Querformat');
    await page.getByTestId('book-template-from-project').click();
    await expect(page.getByTestId('book-template-name')).toHaveValue(/\(Vorlage\)$/);
    await expect(page.getByTestId('book-template-width')).toHaveValue('297');
    await expect(rows.first()).toContainText('Text + Bild');
    await expect(rows.first().getByRole('combobox')).toHaveValue('once');

    // import the exported file: the id is taken, so it becomes a new template
    await page.getByTestId('book-template-import-file').setInputFiles(exported);
    await expect(page.getByRole('status')).toContainText('Importiert');
    await expect(page.getByTestId('book-template-name')).toHaveValue('Mein Querformat');
    await page.getByTestId('book-template-save').click();
    await expect(page.getByTestId('book-template-library-item')).toHaveCount(2);

    // delete one from the book template step
    await page.getByRole('button', { name: '← Zurück' }).click();
    await expect(page.getByTestId('own-book-template-card')).toHaveCount(2);
    await page.getByTestId('own-book-template-card').first().getByRole('button', { name: 'Löschen' }).click();
    await expect(page.getByTestId('own-book-template-card')).toHaveCount(1);
  });
});
