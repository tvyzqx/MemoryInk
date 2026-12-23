import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { createTestJpeg } from './fixtures/create-test-image.js';
import * as fs from 'node:fs';
import * as os from 'node:os';

// ============================================
// Helper: navigate to export step
// ============================================

async function goToExportStep(page: Page, tmpDir: string) {
  const imgPath = path.join(tmpDir, 'photo.jpg');
  fs.writeFileSync(imgPath, createTestJpeg());

  await page.goto('/');
  await page.locator('input[type="file"]').first().setInputFiles(imgPath);

  // After the import the app continues to the template step
  await page.getByRole('button', { name: /Layout generieren/i }).click();
  await page.getByRole('button', { name: 'Exportieren →' }).click();

  await expect(page.getByRole('heading', { name: 'Druckfertig exportieren' })).toBeVisible({ timeout: 5000 });
}

test.describe('PDF exportieren', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-export-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('bietet PDF/X-4 an und nennt die Fähigkeiten des Servers', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await page.getByRole('button', { name: 'PDF/X-4', exact: true }).click();
    await expect(page.getByRole('button', { name: 'PDF/X-4', exact: true })).toHaveClass(/btn-primary/);
    await expect(page.getByText(/Transparenzen bleiben erhalten/)).toBeVisible();
    if (process.env.E2E_API) {
      await page.getByRole('button', { name: 'Auf dem Server' }).click();
      // The local API uses the system Ghostscript (< 10.05 → X-3 fallback, or ≥ 10.05 without hint)
      const caps = await (await page.request.get(`${process.env.E2E_API_URL ?? 'http://localhost:3901'}/export/presets`)).json();
      const hint = page.getByTestId('format-capability-hint');
      if (caps.capabilities.cmyk && !caps.capabilities.pdfx4) {
        await expect(hint).toContainText('10.05');
      } else if (!caps.capabilities.cmyk) {
        await expect(hint).toContainText('RGB-PDF');
      }
    }
  });

  test('zeigt Exportziel-Auswahl', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await expect(page.getByRole('button', { name: 'Umschlag + Innenteil' })).toHaveClass(/btn-primary/);
    await page.getByRole('button', { name: 'Nur Umschlag' }).click();
    await expect(page.getByRole('button', { name: 'Nur Umschlag' })).toHaveClass(/btn-primary/);
    await expect(page.getByRole('button', { name: 'Nur Innenteil' })).not.toHaveClass(/btn-primary/);
  });

  test('Format wechseln setzt Farbraum', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    // default preset: PDF/X-4 in CMYK
    await expect(page.getByRole('button', { name: 'PDF/X-4', exact: true })).toHaveClass(/btn-primary/);
    await page.getByRole('button', { name: 'PDF (RGB)' }).click();
    await expect(page.getByRole('button', { name: 'PDF (RGB)' })).toHaveClass(/btn-primary/);
    await page.getByRole('button', { name: 'PDF/X-1a' }).click();
    await expect(page.getByRole('button', { name: 'PDF/X-1a' })).toHaveClass(/btn-primary/);
    await expect(page.getByText(/Farbe: CMYK · PDF\/X-1a/)).toBeVisible();
  });

  test('Druckerei-Preset übernimmt Einstellungen und prüft Seitenzahl', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await page.locator('#export-preset').selectOption('cewe');
    await expect(page.locator('#export-binding')).toHaveValue('hardcover');
    await expect(page.getByText(/erwartet mindestens 26/)).toBeVisible();
  });

  test('zeigt Buchrücken-Berechnung und erlaubt manuellen Wert', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    // default preset (A4 hardcover): spine 4 mm + 0.1 mm per page, boards 5 mm larger than the page
    const pages = Number((await page.getByText(/A4 hoch Hardcover 60 S\. \(200 g matt\), \d+ Seiten\)/).innerText()).match(/(\d+) Seiten/)![1]);
    await expect(page.getByText(`${Math.round((4 + pages * 0.1) * 10) / 10} mm (A4 hoch Hardcover`)).toBeVisible();
    await expect(page.getByTestId('export-cover-panel')).toContainText('215 × 302 mm');
    await expect(page.getByText(/Einschlag:/)).toBeVisible();
    await expect(page.getByTestId('export-spine-hint')).toContainText('Fertigungstoleranz bis 10 %');
    // other paper → generic spine calculation (the boards depend on the binding only)
    await page.locator('#export-paper').selectOption('115gsm');
    await expect(page.getByText(/\(berechnet\)/)).toBeVisible();
    await expect(page.getByTestId('export-cover-panel')).toContainText('215 × 302 mm');
    // softcover: no boards, no wrap fields
    await page.locator('#export-binding').selectOption('softcover');
    await expect(page.getByTestId('export-cover-panel')).toHaveCount(0);
    await expect(page.locator('#export-wrap')).toHaveCount(0);
    await page.locator('#export-binding').selectOption('hardcover');
    await page.locator('#export-spine').fill('12.5');
    await expect(page.getByText('12.5 mm (manuell)')).toBeVisible();
  });

  test('zeigt Schnittmarken-Option', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await expect(page.getByText(/Schnittmarken/i).first()).toBeVisible();
  });

  test('"Zurück" navigiert zum Editor', async ({ page }) => {
    await goToExportStep(page, tmpDir);
    await page.getByRole('button', { name: /Zurück/i }).click();
    await expect(page.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 3000 });
  });

  // Full export against a running API — enable with E2E_API=1 (API on VITE_API_URL)
  test('exportiert druckfertige PDFs über die API', async ({ page }) => {
    test.skip(!process.env.E2E_API, 'benötigt laufende API (E2E_API=1)');
    test.setTimeout(180_000);
    await goToExportStep(page, tmpDir);
    await page.getByRole('button', { name: 'Auf dem Server' }).click();
    await page.getByRole('button', { name: 'PDF exportieren' }).click();
    const result = page.getByTestId('export-result');
    await expect(result).toBeVisible({ timeout: 150_000 });
    await expect(result.getByRole('link', { name: /Innenteil/ })).toBeVisible();
  });

  test('exportiert Doppelseiten für Layflat über die API', async ({ page }) => {
    test.skip(!process.env.E2E_API, 'benötigt laufende API (E2E_API=1)');
    test.setTimeout(180_000);
    await goToExportStep(page, tmpDir, 3);
    await page.getByLabel('Innenseiten').selectOption('spreads');
    await page.getByRole('button', { name: 'Auf dem Server' }).click();
    await page.getByRole('button', { name: 'PDF exportieren' }).click();
    const result = page.getByTestId('export-result');
    await expect(result).toBeVisible({ timeout: 150_000 });
    const href = await result.getByRole('link', { name: /Prüfbericht|Bericht|report/i }).getAttribute('href');
    const report = await (await page.request.get(href!)).json();
    expect(report.pageLayout).toBe('spreads');
    expect(report.contentPdfPageCount).toBe(Math.floor(report.contentPageCount / 2) + 1);
  });
});
