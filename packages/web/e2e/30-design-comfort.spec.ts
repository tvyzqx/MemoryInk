import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToEditStep, isolateTemplateLibrary } from './helpers.js';

test.describe('Gestalten: Einsetzen und Rückgängig', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-comfort-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test.beforeEach(async ({ page }) => {
    await isolateTemplateLibrary(page);
  });

  test('Fotos nacheinander anklicken füllt die leeren Plätze der Reihe nach', async ({ page }) => {
    await goToEditStep(page, tmpDir, 6);
    await page.locator('.sidebar [data-page="1"]').click();
    await page.getByRole('button', { name: '+ Seite hinzufügen' }).click();
    await page.locator('.sidebar-right .template-card[data-template-id="grid-2x2"]').click();
    const slots = page.getByTestId('page-preview').locator('.slot-container');
    const photos = page.getByTestId('image-sidebar').locator('.image-thumbnail');
    await expect(slots).toHaveCount(4);
    await expect(page.getByTestId('page-preview').getByTestId('slot-image')).toHaveCount(0);

    await slots.nth(0).click();
    for (const i of [0, 1, 2, 3]) {
      await photos.nth(i).click();
      await expect(page.getByTestId('page-preview').getByTestId('slot-image')).toHaveCount(i + 1);
    }
    await expect(page.locator('.slot-active')).toHaveCount(0);
  });

  test('Rückgängig zeigt die geänderte Seite; neu generieren fragt nach und lässt sich zurücknehmen', async ({ page }) => {
    await goToEditStep(page, tmpDir, 6);
    const title = page.getByTestId('editor-page-title');
    const questions: string[] = [];
    let answer = false;
    page.on('dialog', async (dialog) => {
      questions.push(dialog.message());
      await (answer ? dialog.accept() : dialog.dismiss());
    });
    const regenerate = async () => {
      await page.getByRole('button', { name: '← Template ändern' }).click();
      await page.getByRole('button', { name: /Layout generieren/i }).click();
    };

    // nothing designed yet: no question
    await regenerate();
    await expect(title).toBeVisible();
    expect(questions).toHaveLength(0);

    await page.locator('.sidebar [data-page="2"]').click();
    await page.locator('.sidebar-right .template-card[data-template-id="grid-3x3"]').click();
    await expect(title).toContainText('3x3');
    await page.locator('.sidebar [data-page="1"]').click();
    await page.getByRole('button', { name: 'Rückgängig' }).click();
    await expect(title).toContainText('Seite 2');
    await expect(title).not.toContainText('3x3');
    await page.getByRole('button', { name: 'Wiederholen' }).click();
    await expect(title).toContainText('3x3');

    // „Abbrechen“ keeps the book
    await regenerate();
    expect(questions).toHaveLength(1);
    await expect(page.getByRole('heading', { name: 'Buch-Template auswählen' })).toBeVisible();
    answer = true;
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await page.locator('.sidebar [data-page="2"]').click();
    await expect(title).not.toContainText('3x3');
    await page.getByRole('button', { name: 'Rückgängig' }).click();
    await page.locator('.sidebar [data-page="2"]').click();
    await expect(title).toContainText('3x3');
  });
});
