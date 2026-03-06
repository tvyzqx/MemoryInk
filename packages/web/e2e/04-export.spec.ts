import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestJpeg } from './fixtures/create-test-image.js';
import * as fs from 'node:fs';
import * as os from 'node:os';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ============================================
// Helper: navigate to export step
// ============================================

async function goToExportStep(page: Page, tmpDir: string) {
  const imgPath = path.join(tmpDir, 'photo.jpg');
  fs.writeFileSync(imgPath, createTestJpeg());

  await page.goto('/');
  const fileInput = page.locator('input[type="file"]');
  await fileInput.setInputFiles(imgPath);
  await expect(page.getByRole('button', { name: /Weiter/i })).toBeVisible({ timeout: 5000 });
  await page.getByRole('button', { name: /Weiter/i }).click();

  await expect(page.getByText('Buch-Template auswählen')).toBeVisible({ timeout: 3000 });
  await page.getByRole('button', { name: /Layout generieren/i }).click();

  await expect(page.getByRole('button', { name: /Exportieren/i })).toBeVisible({ timeout: 5000 });
  await page.getByRole('button', { name: /Exportieren/i }).click();

  await expect(page.getByText(/PDF exportieren/i)).toBeVisible({ timeout: 3000 });
}

test.describe('PDF exportieren', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-export-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('zeigt Export-Schritt mit Einstellungen', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await expect(page.getByText(/PDF exportieren/i)).toBeVisible();
  });

  test('zeigt Exportziel-Auswahl (Cover / Inhalt / Alles)', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await expect(page.getByRole('button', { name: 'Nur Cover' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Nur Inhalt' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Alles' })).toBeVisible();
  });

  test('zeigt Format-Auswahl (pdf, pdf-x1a, pdf-x4)', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await expect(page.getByRole('button', { name: 'pdf' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'pdf-x1a' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'pdf-x4' })).toBeVisible();
  });

  test('Exportziel wechseln durch Klick', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await page.getByRole('button', { name: 'Nur Cover' }).click();
    await expect(page.getByRole('button', { name: 'Nur Cover' })).toHaveClass(/btn-primary/);
    await expect(page.getByRole('button', { name: 'Nur Inhalt' })).not.toHaveClass(/btn-primary/);
  });

  test('Format wechseln durch Klick', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await page.getByRole('button', { name: 'pdf-x1a' }).click();
    await expect(page.getByRole('button', { name: 'pdf-x1a' })).toHaveClass(/btn-primary/);
    await expect(page.getByRole('button', { name: 'pdf' })).not.toHaveClass(/btn-primary/);
  });

  test('zeigt DPI-Einstellung', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await expect(page.getByText(/DPI/i)).toBeVisible();
  });

  test('zeigt Schnittmarken-Toggle', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await expect(page.getByText(/Schnittmarken/i)).toBeVisible();
  });

  test('zeigt Beschnitt-Toggle', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await expect(page.getByText(/Beschnitt/i)).toBeVisible();
  });

  test('zeigt Export-Button', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await expect(page.getByRole('button', { name: /Exportieren|Export/i }).last()).toBeVisible();
  });

  test('"Zurück zum Editor" navigiert zurück', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await page.getByRole('button', { name: /Zurück/i }).click();
    await expect(page.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 3000 });
  });
});
