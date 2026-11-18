import { test, expect } from '@playwright/test';
import * as crypto from 'node:crypto';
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

  test('speichert den SHA-256 des Originals in IndexedDB (Schema v3)', async ({ page }) => {
    const [file] = writeTestImages(tmpDir, 1, 'hash');
    const expected = crypto.createHash('sha256').update(fs.readFileSync(file!)).digest('hex');
    await importImages(page, [file!]);

    // The originals are written to IndexedDB in the background after the import
    const read = () =>
      page.evaluate(
      () =>
        new Promise<{ version: number; stores: string[]; hashes: Array<string | undefined> }>((resolve, reject) => {
          const req = indexedDB.open('memoryink');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const all = db.transaction('images').objectStore('images').getAll();
            all.onsuccess = () => {
              resolve({
                version: db.version,
                stores: [...db.objectStoreNames].sort(),
                hashes: (all.result as Array<{ sha256?: string }>).map((i) => i.sha256),
              });
              db.close();
            };
          };
        }),
    );
    await expect.poll(async () => (await read()).hashes.length, { timeout: 10_000 }).toBe(1);
    const stored = await read();
    expect(stored.version).toBe(3);
    expect(stored.stores).toEqual(['images', 'outbox', 'overwritten', 'projects', 'sync']);
    expect(stored.hashes).toEqual([expected]);
  });
});
