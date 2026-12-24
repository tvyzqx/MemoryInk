import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToEditStep, goToExportStep, importImages, isolateTemplateLibrary, openSidebarTab, writeTestImages } from './helpers.js';

test.describe('Projekt wechseln, Bilder entfernen, Export-Komfort, Umschlag als Fläche', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-flow-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('Klick auf den Titel führt zur Startseite: Projekt fortsetzen oder neu beginnen', async ({ page }) => {
    await importImages(page, writeTestImages(tmpDir, 2, 'home'), 'Erstes Buch');
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(page.getByTitle(/Rückgängig/i)).toBeVisible();

    await page.getByTestId('header-home').click();
    await expect(page.getByRole('heading', { name: 'Neues Fotobuch erstellen' })).toBeVisible();
    const cont = page.getByTestId('continue-project');
    await expect(cont).toContainText('Erstes Buch');

    // continue the book
    await cont.getByTestId('continue-project-open').click();
    await expect(page.getByTitle(/Rückgängig/i)).toBeVisible();
    await expect(page.locator('.header-project')).toHaveText('Erstes Buch');

    // or start a new one
    await page.getByTestId('header-home').click();
    await importImages(page, writeTestImages(tmpDir, 1, 'second'), 'Zweites Buch');
    await expect(page.locator('.header-project')).toHaveText('Zweites Buch');
    await page.getByTestId('header-home').click();
    await expect(page.getByTestId('saved-projects')).toContainText('Erstes Buch');
    await expect(page.getByTestId('saved-projects')).toContainText('Zweites Buch');
  });

  test('importierte Bilder lassen sich wieder entfernen (Import und Editor)', async ({ page }) => {
    await importImages(page, writeTestImages(tmpDir, 3, 'remove'));
    await page.getByRole('button', { name: /Zurück/i }).click();
    await expect(page.getByText('3 Bilder importiert')).toBeVisible();
    const first = page.locator('.image-thumbnail-wrap').first();
    await first.hover();
    await first.getByTestId('image-remove').click();
    await expect(page.getByText('2 Bilder importiert')).toBeVisible();

    // editor: a placed photo leaves its page after the confirmation
    await page.getByRole('button', { name: /Weiter/i }).click();
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(page.getByTitle(/Rückgängig/i)).toBeVisible();
    const used = page.getByTestId('image-sidebar').locator('.image-thumbnail-wrap');
    const before = await used.count();
    expect(before).toBeGreaterThan(0);
    page.once('dialog', (d) => void d.accept());
    await used.last().hover();
    await used.last().getByTestId('image-remove').click();
    await expect(used).toHaveCount(before - 1);
    // undo brings it back
    await page.getByTitle(/Rückgängig/i).click();
    await expect(used).toHaveCount(before);
  });

  test('Seite in der Seitenleiste des Exports öffnet sie im Editor', async ({ page }) => {
    await goToExportStep(page, tmpDir, 2);
    await page.locator('.sidebar [data-page="1"]').click();
    await expect(page.getByTestId('editor-page-title')).toContainText('Seite 1 von');
    await expect(page.getByRole('heading', { name: 'Druckfertig exportieren' })).toHaveCount(0);
  });

  test('Prüfhinweise ignorieren: bleibt im Projekt, lässt sich zurückholen', async ({ page }) => {
    await goToExportStep(page, tmpDir, 1);
    const live = page.getByTestId('live-preflight');
    // the list of shown issues (the ignored ones are listed separately)
    const shown = live.locator(':scope > ul > li[data-code]');
    const count = await shown.count();
    expect(count).toBeGreaterThan(0);
    const text = (await shown.first().textContent())!.replace('Ignorieren', '').trim();
    await shown.first().getByTestId('issue-ignore').click();
    await expect(shown).toHaveCount(count - 1);
    await expect(page.getByTestId('ignored-issues')).toContainText('ignoriert');

    // still ignored after a reload
    await page.waitForTimeout(800); // auto-save
    await page.reload();
    await page.getByTestId('continue-project-open').click();
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await expect(page.getByTestId('ignored-issues')).toBeVisible();
    await expect(shown).toHaveCount(count - 1);

    // show them, then check them all again
    await page.getByTestId('ignored-issues-toggle').click();
    await expect(page.getByTestId('ignored-issues').locator('li').filter({ hasText: text.slice(0, 30) })).toBeVisible();
    await page.getByTestId('ignored-issues-restore').click();
    await expect(page.getByTestId('ignored-issues')).toHaveCount(0);
    await expect(shown).toHaveCount(count);
  });

  test('Export zeigt Laufzeit und lässt sich abbrechen', async ({ page }) => {
    await goToExportStep(page, tmpDir, 1);
    // the export runs as a job on the server: upload in packages, then poll the job
    const calls: string[] = [];
    await page.route(/\/export-(uploads|jobs)(\/|$)/, async (route) => {
      const req = route.request();
      const url = new URL(req.url()).pathname;
      calls.push(`${req.method()} ${url.slice(url.indexOf('/export-'))}`);
      const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (req.method() === 'POST' && url.endsWith('/export-uploads')) return json({ id: 'tmp-1-aaaaaaaaaaaa' }, 201);
      if (url.endsWith('/images')) return json({ received: 1, total: 1 });
      if (req.method() === 'POST' && url.endsWith('/export-jobs')) return json({ id: 'job-e2e', status: 'queued', queuePosition: 2 }, 202);
      if (req.method() === 'DELETE') return json({ id: 'job-e2e', status: 'cancelled' });
      return json({ id: 'job-e2e', status: 'running', progress: { step: 'convert', part: 'content' } });
    });
    await page.getByRole('button', { name: 'Auf dem Server' }).click();
    await page.getByRole('button', { name: 'PDF exportieren' }).click();
    const progress = page.getByTestId('export-progress');
    await expect(progress).toBeVisible();
    await expect(progress).toContainText('Innenteil wird für den Druck umgewandelt', { timeout: 10_000 });
    await expect(page.getByTestId('export-elapsed')).toHaveText(/^0:0[1-9]/, { timeout: 5000 });
    expect(calls.filter((c) => c.startsWith('POST /export-uploads/tmp-1-aaaaaaaaaaaa/export-jobs'))).toHaveLength(1);

    await page.getByTestId('export-cancel').click();
    await expect(progress).toHaveCount(0);
    await expect(page.getByTestId('export-cancelled')).toBeVisible();
    await expect(page.getByRole('button', { name: 'PDF exportieren' })).toBeEnabled();
    // „Abbrechen“ also stops the job on the server
    await expect.poll(() => calls.includes('DELETE /export-jobs/job-e2e')).toBe(true);
  });

  test('Beschnitt: PDF-Seite ist Endformat plus Beschnitt, Schnittmarken nur auf Wunsch', async ({ page }) => {
    await goToExportStep(page, tmpDir, 1);
    const size = page.getByTestId('export-content-file-size');
    const checkbox = page.getByRole('checkbox', { name: /Schnittmarken/ });
    await expect(checkbox).not.toBeChecked();
    await page.getByTestId('export-bleed').fill('3');
    await expect(size).toContainText('2 × 3 mm Beschnitt');
    await expect(size).not.toContainText('Schnittmarken');
    const text = (await size.textContent()) ?? '';
    const [w, h] = (text.match(/([\d,]+) × ([\d,]+) mm/) ?? []).slice(1).map((v) => Number(v.replace(',', '.')));
    await page.getByTestId('export-bleed').fill('5');
    await expect(size).toContainText(`${w! + 4} × ${h! + 4} mm`);
    await checkbox.check();
    await expect(size).toContainText('Rand für Schnittmarken');
  });

  test('Umschlag als eine Fläche: Rückseite, Rücken und Vorderseite gemeinsam', async ({ page }) => {
    await goToEditStep(page, tmpDir, 2);
    await page.locator('.sidebar [data-page="cover"]').click();
    await openSidebarTab(page, 'layout');
    const toggle = page.getByTestId('cover-spread-toggle').getByRole('checkbox');
    await expect(toggle).not.toBeChecked();
    await toggle.check();

    // one wide canvas, the back cover is part of it
    const preview = page.getByTestId('page-preview');
    await expect(preview).toHaveClass(/page-preview-cover-surface/);
    const box = (await preview.boundingBox())!;
    expect(box.width).toBeGreaterThan(box.height * 1.3);
    await expect(preview.getByTestId('cover-surface-spine')).toBeVisible();
    await expect(page.locator('.sidebar [data-page="back"]')).toHaveCount(0);
    await expect(page.locator('.sidebar [data-page="cover"]')).toContainText('Umschlag');

    // only surface layouts are offered for it
    await expect(page.getByText('Umschlag-Layout')).toBeVisible();
    await expect(page.locator('.layout-panel [data-template-id="cover-panorama-title"]')).toHaveClass(/selected/);
    await expect(page.locator('.layout-panel [data-template-id="grid-2x2"]')).toHaveCount(0);
    await page.locator('.layout-panel [data-template-id="cover-panorama"]').click();
    await expect(page.getByTestId('editor-page-title')).toContainText('Umschlag: Panorama');
    await expect(page.getByTestId('editor-page-title')).toHaveText(/^Umschlag\s*·/);

    // guides show the spine inside the surface
    await page.getByRole('button', { name: 'Hilfslinien' }).click();
    await expect(preview.getByTestId('guide-surface-spine')).toBeAttached();

    // content pages do not offer surface layouts
    await page.locator('.sidebar [data-page="1"]').click();
    await expect(page.locator('.layout-panel [data-template-id="cover-panorama"]')).toHaveCount(0);

    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await expect(page.getByTestId('export-cover-surface')).toBeVisible();

    // switching back restores front and back cover
    await page.locator('.sidebar [data-page="cover"]').click();
    await openSidebarTab(page, 'layout');
    await page.getByTestId('cover-spread-toggle').getByRole('checkbox').uncheck();
    await expect(page.locator('.sidebar [data-page="back"]')).toHaveCount(1);
    await expect(page.getByTestId('editor-page-title')).toHaveText(/^Cover\s*·/);
  });

  test('Umschlag-Layout im Vorlagen-Editor: breite Fläche mit Rücken, nur auf den Umschlag anwendbar', async ({ page }) => {
    await isolateTemplateLibrary(page);
    await goToEditStep(page, tmpDir, 2);
    await page.locator('.sidebar [data-page="cover"]').click();
    await openSidebarTab(page, 'layout');
    await page.getByTestId('cover-spread-toggle').getByRole('checkbox').check();

    // adapting the surface layout: a wide canvas, marked as cover surface layout
    await openSidebarTab(page, 'layout');
    await page.getByTestId('edit-page-template').click();
    await expect(page.getByRole('heading', { name: 'Template-Editor' })).toBeVisible();
    await expect(page.getByTestId('template-cover-spread')).toBeChecked();
    await expect(page.getByTestId('template-surface-size')).toContainText('Rücken');
    const canvas = page.locator('.konvajs-content canvas').first();
    let box = (await canvas.boundingBox())!;
    expect(box.width).toBeGreaterThan(box.height * 1.3); // A4 portrait: two pages + spine
    await expect(page.getByTestId('template-save-apply')).toBeVisible();

    // as a page layout it has the page's proportions and cannot be applied to the cover surface
    await page.getByTestId('template-cover-spread').uncheck();
    await expect(page.getByTestId('template-surface-size')).toHaveCount(0);
    await expect(page.getByTestId('template-save-apply')).toHaveCount(0);
    box = (await canvas.boundingBox())!;
    expect(box.width).toBeLessThan(box.height * 0.9);

    // back to a surface layout: save and apply → the cover uses the own layout
    await page.getByTestId('template-cover-spread').check();
    await page.getByTestId('template-save-apply').click();
    await expect(page.getByTestId('page-preview')).toHaveClass(/page-preview-cover-surface/);
    await expect(page.getByTestId('editor-page-title')).toContainText('(Kopie)');
    await expect(page.locator('.layout-panel [data-testid="own-template-card"]')).toHaveCount(1);

    // content pages do not offer it
    await page.locator('.sidebar [data-page="1"]').click();
    await expect(page.locator('.layout-panel [data-testid="own-template-card"]')).toHaveCount(0);
  });
});
