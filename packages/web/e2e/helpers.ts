import { expect, type Page } from '@playwright/test';
import path from 'node:path';
import * as fs from 'node:fs';
import { createTestJpeg } from './fixtures/create-test-image.js';

/** Write `count` test JPEGs into `dir` and return their paths */
export function writeTestImages(dir: string, count: number, prefix = 'photo'): string[] {
  return Array.from({ length: count }, (_, i) => {
    const p = path.join(dir, `${prefix}-${i}.jpg`);
    fs.writeFileSync(p, createTestJpeg());
    return p;
  });
}

/** Start screen → upload files. The app continues to the template step automatically. */
export async function importImages(page: Page, files: string[], projectName?: string) {
  await page.goto('/');
  if (projectName) {
    const input = page.getByRole('textbox').first();
    await input.fill(projectName);
  }
  await page.locator('input[type="file"]').first().setInputFiles(files);
  await expect(page.getByRole('heading', { name: 'Buch-Template auswählen' })).toBeVisible({ timeout: 10_000 });
}

export async function goToTemplateStep(page: Page, dir: string, imageCount = 1) {
  await importImages(page, writeTestImages(dir, imageCount));
}

export async function goToEditStep(page: Page, dir: string, imageCount = 3) {
  await goToTemplateStep(page, dir, imageCount);
  await page.getByRole('button', { name: /Layout generieren/i }).click();
  await expect(page.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 5000 });
}

export async function goToExportStep(page: Page, dir: string, imageCount = 1) {
  await goToEditStep(page, dir, imageCount);
  await page.getByRole('button', { name: 'Exportieren →' }).click();
  await expect(page.getByRole('heading', { name: 'Druckfertig exportieren' })).toBeVisible({ timeout: 5000 });
}

/**
 * Keep the template library of this page local: tests that count own templates must not get
 * the account's library (servers without login share one for all devices).
 */
export async function isolateTemplateLibrary(page: Page) {
  await page.route('**/sync/library', (route) => route.abort());
}

/** Right sidebar of the editor: open „Fotos“ or „Layout“ */
export async function openSidebarTab(page: Page, tab: 'photos' | 'layout') {
  await page.getByTestId(`sidebar-tab-${tab}`).click();
}

/** Choose a layout for the selected page */
export async function chooseLayout(page: Page, templateId: string) {
  await openSidebarTab(page, 'layout');
  await page.locator(`.sidebar-right .template-card[data-template-id="${templateId}"]`).click();
}

/** Unfold „Automatisch verteilen, Kapitel“ */
export async function openDistribute(page: Page) {
  await openSidebarTab(page, 'photos');
  const more = page.getByTestId('distribute-more');
  if (!(await more.evaluate((el) => (el.parentElement as HTMLDetailsElement).open))) await more.click();
}
