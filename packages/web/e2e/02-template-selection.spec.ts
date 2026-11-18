import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToTemplateStep } from './helpers.js';

test.describe('Template auswählen', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-template-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('zeigt Book-Templates als Karten, das erste ist ausgewählt', async ({ page }) => {
    await goToTemplateStep(page, tmpDir);
    expect(await page.locator('.template-card').count()).toBeGreaterThan(1);
    await expect(page.locator('.template-card.selected')).toHaveCount(1);
  });

  test('Template wechseln durch Klick', async ({ page }) => {
    await goToTemplateStep(page, tmpDir);
    const cards = page.locator('.template-card');
    await cards.nth(1).click();
    await expect(page.locator('.template-card.selected')).toHaveCount(1);
    await expect(cards.nth(1)).toHaveClass(/selected/);
  });

  test('zeigt Template-Größe und Layouts', async ({ page }) => {
    await goToTemplateStep(page, tmpDir);
    await expect(page.getByText(/mm/).first()).toBeVisible();
    await expect(page.getByText(/Layouts/).first()).toBeVisible();
  });

  test('"Zurück" navigiert zurück zum Import', async ({ page }) => {
    await goToTemplateStep(page, tmpDir);
    await page.getByRole('button', { name: /Zurück/i }).click();
    await expect(page.getByText('Neues Fotobuch erstellen')).toBeVisible({ timeout: 3000 });
  });

  test('"Layout generieren" öffnet den Editor', async ({ page }) => {
    await goToTemplateStep(page, tmpDir);
    await expect(page.getByRole('button', { name: /Layout generieren/i })).toBeEnabled();
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(page.getByText(/Seiten \(\d+\)/)).toBeVisible({ timeout: 5000 });
  });
});
