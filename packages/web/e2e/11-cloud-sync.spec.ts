import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { importImages } from './helpers.js';
import { createTestPng } from './fixtures/create-test-image.js';

// Cloud sync of a project between two "devices" (two browser contexts) against an API with
// MEMORYINK_AUTH=token — same setup as 10-auth-token.spec.ts:
//   E2E_TOKEN_WEB=http://localhost:3904  E2E_TOKEN=<token from `memoryink user add e2e`>
const WEB = process.env.E2E_TOKEN_WEB;
const TOKEN = process.env.E2E_TOKEN;

async function login(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Für die Cloud anmelden' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Zugangs-Token').fill(TOKEN!);
  await dialog.getByRole('button', { name: 'Anmelden' }).click();
  await expect(dialog).toBeHidden();
}

/** Number of images of the project with an original in IndexedDB */
function localImageCount(page: Page, projectName: string): Promise<number> {
  return page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('memoryink');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const all = <T,>(store: string) =>
      new Promise<T[]>((resolve) => {
        const r = db.transaction(store).objectStore(store).getAll();
        r.onsuccess = () => resolve(r.result as T[]);
      });
    const projects = await all<{ id: string; name: string }>('projects');
    const id = projects.find((p) => p.name === name)?.id;
    const images = await all<{ projectId: string; sha256?: string }>('images');
    db.close();
    return images.filter((i) => i.projectId === id && i.sha256).length;
  }, projectName);
}

test.describe('Cloud-Sync zwischen zwei Geräten (MEMORYINK_AUTH=token)', () => {
  test.skip(!WEB || !TOKEN, 'benötigt E2E_TOKEN_WEB und E2E_TOKEN (API im token-Modus)');
  test.use({ baseURL: WEB });

  let tmpDir: string;
  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-sync-'));
  });
  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('Gerät A sichert, Gerät B lädt und sieht spätere Änderungen', async ({ browser }) => {
    test.setTimeout(120_000);
    const name = `Sync-Test ${Date.now()}`;

    // ---- Gerät A: Projekt anlegen und in der Cloud sichern
    const deviceA = await browser.newContext();
    const a = await deviceA.newPage();
    // Valid images (the server checks them with sharp; the minimal test JPEG is not strictly valid)
    const files = await Promise.all(
      [120, 200].map(async (gray, i) => {
        const file = path.join(tmpDir, `sync-${i}.png`);
        fs.writeFileSync(file, await createTestPng(64, 48, gray));
        return file;
      }),
    );
    await importImages(a, files, name);
    await a.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(a.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 5000 });
    await expect(a.locator('.header')).toContainText(name);
    const statusA = a.getByTestId('sync-status');
    await expect(statusA).toHaveAttribute('data-phase', 'off');
    await a.getByTestId('sync-enable').click();
    await login(a);
    await expect(statusA).toHaveAttribute('data-phase', 'idle', { timeout: 20_000 });
    await expect(statusA).toHaveAttribute('data-revision', '1');
    const projectName = name;
    const pagesA = await a.locator('.page-thumbnail').count();

    // ---- Gerät B: anmelden, Projekt aus „In der Cloud“ laden
    const deviceB = await browser.newContext();
    const b = await deviceB.newPage();
    await b.goto('/');
    const remote = b.getByTestId('remote-projects');
    await remote.getByRole('button', { name: 'Anmelden' }).click();
    await login(b);
    const item = remote.getByRole('listitem').filter({ hasText: projectName }).first();
    await expect(item).toBeVisible({ timeout: 10_000 });
    await item.getByRole('button', { name: 'Laden' }).click();

    await expect(b.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 10_000 });
    await expect(b.locator('.page-thumbnail')).toHaveCount(pagesA);
    await expect(b.getByTestId('sync-status')).toHaveAttribute('data-phase', 'idle', { timeout: 20_000 });
    await expect.poll(() => localImageCount(b, projectName), { timeout: 20_000 }).toBe(2);
    // The downloaded originals are shown (object URLs, not empty paths)
    await expect(b.locator('img[src^="blob:"]').first()).toBeVisible({ timeout: 10_000 });

    // ---- Gerät A ändert (Seite hinzufügen) → Push als Fast-Forward
    await a.getByRole('button', { name: '+ Seite hinzufügen' }).click();
    await expect(a.locator('.page-thumbnail')).toHaveCount(pagesA + 1);
    await expect(statusA).toHaveAttribute('data-revision', '2', { timeout: 20_000 });

    // ---- Gerät B: beim erneuten Öffnen wird gezogen
    await b.reload();
    const saved = b.getByTestId('saved-projects');
    await saved.getByRole('listitem').filter({ hasText: projectName }).getByRole('button', { name: 'Öffnen' }).click();
    await expect(b.locator('.page-thumbnail')).toHaveCount(pagesA + 1, { timeout: 20_000 });
    await expect(b.getByTestId('sync-status')).toHaveAttribute('data-revision', '2');

    // ---- Beide ändern gleichzeitig: B bekommt beim Push einen 409 und legt eine Kopie an
    await b.getByRole('button', { name: '+ Seite hinzufügen' }).click();
    await a.getByRole('button', { name: '+ Seite hinzufügen' }).click();
    await expect(statusA).toHaveAttribute('data-revision', '3', { timeout: 20_000 });
    // B may have pushed first — then A is the one with the copy
    const conflictA = a.getByTestId('sync-conflict');
    const conflictB = b.getByTestId('sync-conflict');
    await expect
      .poll(async () => (await conflictA.count()) + (await conflictB.count()), { timeout: 20_000 })
      .toBe(1);

    await deviceA.close();
    await deviceB.close();
  });
});
