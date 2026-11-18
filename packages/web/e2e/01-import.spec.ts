import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { importImages, writeTestImages } from './helpers.js';

test.describe('Bilder importieren', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-e2e-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('zeigt Import-Schritt beim Start', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Neues Fotobuch erstellen')).toBeVisible();
    await expect(page.getByText('Bilder hierher ziehen')).toBeVisible();
  });

  test('zeigt Tabs für die Import-Quellen', async ({ page }) => {
    await page.goto('/');
    for (const name of ['Dateien', 'immich', 'Google Photos']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    }
  });

  test('zeigt immich-Formular beim Tab-Wechsel', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'immich', exact: true }).click();
    await expect(page.getByRole('button', { name: 'immich', exact: true })).toHaveClass(/active/);
  });

  test('Projektname kann geändert werden', async ({ page }) => {
    await page.goto('/');
    const input = page.getByRole('textbox').first();
    await input.fill('Mein Urlaub 2026');
    await expect(input).toHaveValue('Mein Urlaub 2026');
  });

  test('importiert Bilder und wechselt zur Template-Auswahl', async ({ page }) => {
    await importImages(page, writeTestImages(tmpDir, 2, 'multi'));
    await expect(page.getByText(/2 Bilder werden automatisch/i)).toBeVisible();
  });

  test('"Zurück" zeigt die Anzahl importierter Bilder', async ({ page }) => {
    await importImages(page, writeTestImages(tmpDir, 1, 'single'));
    await page.getByRole('button', { name: /Zurück/i }).click();
    await expect(page.getByText(/1 Bilder importiert/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /Weiter/i })).toBeVisible();
  });
});
