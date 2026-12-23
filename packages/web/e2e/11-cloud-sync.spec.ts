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

/** Images of the project in IndexedDB: previews from the server vs. originals */
function imageKinds(page: Page, projectName: string): Promise<{ previews: number; originals: number }> {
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
    const images = (await all<{ projectId: string; preview?: boolean }>('images')).filter((i) => i.projectId === id);
    db.close();
    return { previews: images.filter((i) => i.preview).length, originals: images.filter((i) => !i.preview).length };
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
    // The downloaded previews are shown (object URLs, not empty paths)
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

    // ---- Beide ändern gleichzeitig verschiedene Stellen (je eine neue Seite): wer zuletzt pusht,
    //      bekommt den 409 und führt zusammen → nach dem Abgleich haben beide beide Seiten
    const statusB = b.getByTestId('sync-status');
    await b.getByRole('button', { name: '+ Seite hinzufügen' }).click();
    await a.getByRole('button', { name: '+ Seite hinzufügen' }).click();
    const revision = async (p: Page) => Number(await p.getByTestId('sync-status').getAttribute('data-revision'));
    // two successful writes: the first push (3) and the merged one (4)
    await expect.poll(async () => Math.max(await revision(a), await revision(b)), { timeout: 30_000 }).toBe(4);
    await expect(statusA).toHaveAttribute('data-phase', 'idle', { timeout: 20_000 });
    await expect(statusB).toHaveAttribute('data-phase', 'idle', { timeout: 20_000 });
    // different units: nothing was overwritten
    await expect(a.getByTestId('sync-overwritten')).toHaveCount(0);
    await expect(b.getByTestId('sync-overwritten')).toHaveCount(0);
    // no conflict copy any more
    await expect(a.locator('.header')).not.toContainText('Konflikt');

    const reopen = async (p: Page) => {
      await p.reload();
      await p
        .getByTestId('saved-projects')
        .getByRole('listitem')
        .filter({ hasText: projectName })
        .first()
        .getByRole('button', { name: 'Öffnen' })
        .click();
      await expect(p.getByTestId('sync-status')).toHaveAttribute('data-revision', '4', { timeout: 20_000 });
      await expect(p.locator('.page-thumbnail')).toHaveCount(pagesA + 3, { timeout: 20_000 });
    };
    await reopen(a);
    await reopen(b);
    const savedCount = await b.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const r = indexedDB.open('memoryink');
        r.onsuccess = () => resolve(r.result);
      });
      const n = await new Promise<number>((resolve) => {
        const r = db.transaction('projects').objectStore('projects').count();
        r.onsuccess = () => resolve(r.result);
      });
      db.close();
      return n;
    });
    expect(savedCount).toBe(1); // no copy

    // ---- Beide ändern dieselbe Einheit (Layout der geöffneten Seite) unterschiedlich:
    //      zuletzt gespeichert gewinnt, das andere Gerät bekommt den Hinweis und kann zurückholen
    const cardsA = a.locator('.template-card:not(.selected)');
    const cardsB = b.locator('.template-card:not(.selected)');
    expect(await cardsA.count()).toBeGreaterThanOrEqual(2);
    const titleA = await cardsA.first().getAttribute('title');
    const titleB = await cardsB.last().getAttribute('title');
    expect(titleA).not.toBe(titleB);
    await cardsA.first().click();
    await cardsB.last().click();
    await expect.poll(async () => Math.max(await revision(a), await revision(b)), { timeout: 30_000 }).toBe(6);

    // The merging device names the other device; the other one gets the notice from the server
    const merging = (p: Page) => p.getByTestId('sync-overwritten').filter({ hasText: 'von einem anderen Gerät' });
    await expect
      .poll(async () => (await merging(a).count()) + (await merging(b).count()), { timeout: 20_000 })
      .toBe(1);
    const aMerged = (await merging(a).count()) === 1;
    const [merger, other, mine, theirs] = aMerged ? [a, b, titleA, titleB] : [b, a, titleB, titleA];
    const notice = merger.getByTestId('sync-overwritten');
    await expect(notice).toContainText('1 Änderung von einem anderen Gerät überschrieben');
    await expect(merger.locator('.template-card.selected')).toHaveAttribute('title', mine!);

    // ---- Das andere Gerät sieht beim nächsten Abgleich, dass seine Änderung überschrieben wurde
    const otherNotice = other.getByTestId('sync-overwritten');
    await expect(async () => {
      if ((await otherNotice.count()) === 0) {
        await other.reload();
        await other
          .getByTestId('saved-projects')
          .getByRole('listitem')
          .filter({ hasText: projectName })
          .first()
          .getByRole('button', { name: 'Öffnen' })
          .click();
      }
      await expect(otherNotice).toContainText('1 Änderung auf einem anderen Gerät überschrieben', { timeout: 8000 });
    }).toPass({ timeout: 40_000 });
    await expect(other.locator('.template-card.selected')).toHaveAttribute('title', mine!);
    await otherNotice.click();
    const otherEntry = other.getByTestId('sync-overwritten-panel').getByTestId('sync-overwritten-item');
    await expect(otherEntry).toContainText('Überschrieben auf einem anderen Gerät');
    await otherEntry.getByRole('button', { name: 'Ausblenden' }).click();
    await expect(otherNotice).toHaveCount(0);

    await notice.click();
    const panel = merger.getByTestId('sync-overwritten-panel');
    const entry = panel.getByTestId('sync-overwritten-item');
    await expect(entry).toHaveCount(1);
    await expect(entry).toContainText('Layout');
    await entry.getByRole('button', { name: 'Zurückholen' }).click();
    await expect(notice).toHaveCount(0);
    await expect(panel).toHaveCount(0);
    await expect(merger.locator('.template-card.selected')).toHaveAttribute('title', theirs!);
    // the restore is a normal edit that is synced
    await expect(merger.getByTestId('sync-status')).toHaveAttribute('data-revision', '7', { timeout: 20_000 });

    await deviceA.close();
    await deviceB.close();
  });

  test('Zweites Gerät: Vorschauen, Export auf dem Server, offline, überall löschen', async ({ browser }) => {
    test.setTimeout(300_000);
    const name = `Zweitgerät ${Date.now()}`;
    const openFromStart = async (p: Page) => {
      await p.reload();
      await p
        .getByTestId('saved-projects')
        .getByRole('listitem')
        .filter({ hasText: name })
        .first()
        .getByRole('button', { name: 'Öffnen' })
        .click();
      await expect(p.getByTestId('sync-status')).not.toHaveAttribute('data-phase', 'off', { timeout: 20_000 });
    };
    const loadFromCloud = async (p: Page) => {
      const item = p.getByTestId('remote-projects').getByRole('listitem').filter({ hasText: name }).first();
      await expect(item).toBeVisible({ timeout: 20_000 });
      await item.getByRole('button', { name: 'Laden' }).click();
      await expect(p.getByTestId('sync-status')).toHaveAttribute('data-phase', 'idle', { timeout: 20_000 });
    };
    const deleteEverywhereFrom = async (p: Page) => {
      await p.reload();
      const item = p.getByTestId('saved-projects').getByRole('listitem').filter({ hasText: name }).first();
      await item.getByRole('button', { name: 'Löschen' }).click();
      const dialog = p.getByTestId('delete-dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByTestId('delete-everywhere').click();
      await expect(dialog).toBeHidden({ timeout: 10_000 });
      await expect(p.getByTestId('saved-projects').getByRole('listitem').filter({ hasText: name })).toHaveCount(0);
    };

    // ---- Gerät A: Projekt mit zwei Bildern in der Cloud sichern
    const deviceA = await browser.newContext();
    const a = await deviceA.newPage();
    const files = await Promise.all(
      [90, 170].map(async (gray, i) => {
        const file = path.join(tmpDir, `second-${i}.png`);
        fs.writeFileSync(file, await createTestPng(1600, 1200, gray));
        return file;
      }),
    );
    await importImages(a, files, name);
    await a.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(a.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 5000 });
    await a.getByTestId('sync-enable').click();
    await login(a);
    await expect(a.getByTestId('sync-status')).toHaveAttribute('data-phase', 'idle', { timeout: 30_000 });

    // ---- Gerät B: lädt das Projekt — zuerst nur Vorschauen
    const deviceB = await browser.newContext();
    const b = await deviceB.newPage();
    await b.goto('/');
    await b.getByTestId('remote-projects').getByRole('button', { name: 'Anmelden' }).click();
    await login(b);
    await loadFromCloud(b);
    await expect.poll(() => imageKinds(b, name), { timeout: 20_000 }).toEqual({ previews: 2, originals: 0 });
    await expect(b.locator('img[src^="blob:"]').first()).toBeVisible({ timeout: 10_000 });
    const statusB = b.getByTestId('sync-status');
    await statusB.click();
    await expect(b.getByTestId('sync-previews')).toContainText('2 Bild(er) nur als Vorschau');
    await expect(b.getByTestId('sync-offline')).not.toBeChecked();
    await statusB.click();

    // ---- Export auf B läuft auf dem Server (aus den Originalen), ohne Originale zu laden
    await b.getByRole('button', { name: 'Exportieren →' }).click();
    await b.getByRole('button', { name: 'Auf dem Server' }).click();
    await b.getByRole('button', { name: 'PDF exportieren' }).click();
    const result = b.getByTestId('export-result');
    await expect(result).toBeVisible({ timeout: 150_000 });
    const href = await result.getByRole('link', { name: /Innenteil/ }).getAttribute('href');
    expect(href).toMatch(/\/exports\/[^/]+\//); // POST /projects/:id/export-jobs, not /tmp-exports
    const reportHref = await result.getByRole('link', { name: /Prüfbericht|Bericht|report/i }).getAttribute('href');
    const report = await (await b.request.get(reportHref!, { headers: { authorization: `Bearer ${TOKEN}` } })).json();
    expect(JSON.stringify(report.issues ?? [])).not.toContain('IMAGE_MISSING');
    // Print resolution came from the originals (1600 px), not from the 1024 px previews
    expect(await imageKinds(b, name)).toEqual({ previews: 2, originals: 0 });
    await b.getByRole('button', { name: /Zurück/i }).click();
    await expect(b.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 5000 });

    // ---- „Offline verfügbar halten“ lädt die Originale
    await statusB.click();
    await b.getByTestId('sync-offline').check();
    await expect.poll(() => imageKinds(b, name), { timeout: 20_000 }).toEqual({ previews: 0, originals: 2 });
    await expect(b.getByTestId('sync-previews')).toHaveCount(0);
    await statusB.click();

    // ---- B ändert offline, A löscht überall → B fragt nach und stellt wieder her
    await deviceB.setOffline(true);
    await b.getByRole('button', { name: '+ Seite hinzufügen' }).click();
    await expect(statusB).toHaveAttribute('data-phase', 'error', { timeout: 20_000 });
    await deleteEverywhereFrom(a);
    await deviceB.setOffline(false);
    await expect(statusB).toHaveAttribute('data-phase', 'deleted', { timeout: 20_000 });
    await b.getByTestId('sync-restore').click();
    await expect(statusB).toHaveAttribute('data-phase', 'idle', { timeout: 20_000 });

    // ---- A sieht das Projekt wieder unter „In der Cloud“ und lädt es
    await a.reload();
    await loadFromCloud(a);
    const pagesB = await b.locator('.page-thumbnail').count();
    await expect(a.locator('.page-thumbnail')).toHaveCount(pagesB, { timeout: 20_000 });

    // ---- B löscht überall → A (ohne lokale Änderungen) entfernt die Kopie mit Hinweis
    await deleteEverywhereFrom(b);
    await a.reload();
    await expect(a.getByTestId('sync-notice')).toContainText(name, { timeout: 20_000 });
    await expect(a.getByTestId('saved-projects').getByRole('listitem').filter({ hasText: name })).toHaveCount(0);
    await expect(a.getByTestId('remote-projects').getByRole('listitem').filter({ hasText: name })).toHaveCount(0);

    await deviceA.close();
    await deviceB.close();
  });
});
