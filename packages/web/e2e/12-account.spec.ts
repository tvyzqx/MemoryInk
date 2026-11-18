import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { importImages } from './helpers.js';
import { createTestPng } from './fixtures/create-test-image.js';

// Stage 6: account panel (storage, ZIP export, „Cloud-Daten löschen“) against an API with
// MEMORYINK_AUTH=token. Uses its own user, because deleting the cloud data would disturb the
// sync tests running in parallel:
//   E2E_TOKEN_WEB=http://localhost:3904  E2E_ACCOUNT_TOKEN=<token from `memoryink user add e2e-konto`>
const WEB = process.env.E2E_TOKEN_WEB;
const TOKEN = process.env.E2E_ACCOUNT_TOKEN;
const USER = process.env.E2E_ACCOUNT_USER ?? 'e2e-konto';
/** API of E2E_TOKEN_WEB (for the clean-up before the test) */
const API = process.env.E2E_TOKEN_API ?? 'http://localhost:3903';

async function login(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Für die Cloud anmelden' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Zugangs-Token').fill(TOKEN!);
  await dialog.getByRole('button', { name: 'Anmelden' }).click();
  await expect(dialog).toBeHidden();
}

test.describe('Cloud-Konto (MEMORYINK_AUTH=token)', () => {
  test.skip(!WEB || !TOKEN, 'benötigt E2E_TOKEN_WEB und E2E_ACCOUNT_TOKEN (API im token-Modus)');
  test.use({ baseURL: WEB });

  let tmpDir: string;
  test.beforeAll(async ({ request }) => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-account-'));
    // The test ends with a restored project: start from an empty account (also after a failed run)
    const res = await request.delete(`${API}/account/data`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { confirm: USER },
    });
    expect(res.ok(), `Aufräumen über ${API} (E2E_TOKEN_API)`).toBe(true);
  });
  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('Speicher anzeigen, alles als ZIP laden, Cloud-Daten löschen – Projekte bleiben lokal', async ({ browser }) => {
    test.setTimeout(120_000);
    const name = `Konto-Test ${Date.now()}`;

    // ---- Gerät A: Projekt mit zwei Bildern in der Cloud sichern
    const deviceA = await browser.newContext({ acceptDownloads: true });
    const a = await deviceA.newPage();
    const files = await Promise.all(
      [90, 170].map(async (gray, i) => {
        const file = path.join(tmpDir, `konto-${i}.png`);
        fs.writeFileSync(file, await createTestPng(64, 48, gray));
        return file;
      }),
    );
    await importImages(a, files, name);
    await a.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(a.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 5000 });
    await a.getByTestId('sync-enable').click();
    await login(a);
    await expect(a.getByTestId('sync-status')).toHaveAttribute('data-phase', 'idle', { timeout: 20_000 });

    // ---- Startseite: Konto-Bereich mit Speicher
    await a.reload();
    const panel = a.getByTestId('account-panel');
    await expect(panel).toBeVisible({ timeout: 10_000 });
    await expect(panel).toContainText(`Cloud-Konto „${USER}“`);
    await expect(a.getByTestId('account-storage')).toContainText('1 Projekt, 2 Bilder');

    // ---- Alle Daten als ZIP
    const downloadPromise = a.waitForEvent('download');
    await a.getByTestId('account-export').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(new RegExp(`^memoryink-${USER}-\\d{4}-\\d{2}-\\d{2}\\.zip$`));
    const zip = path.join(tmpDir, 'konto.zip');
    await download.saveAs(zip);
    const entries = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' });
    expect(entries).toContain('account.json');
    expect(entries).toMatch(/projects\/Konto-Test \d+-[^/]+\/project\.json/);
    expect(entries.match(/\/images\//g)).toHaveLength(2);

    // ---- Gerät B lädt das Projekt (nur Vorschauen)
    const deviceB = await browser.newContext();
    const b = await deviceB.newPage();
    await b.goto('/');
    const remote = b.getByTestId('remote-projects');
    await remote.getByRole('button', { name: 'Anmelden' }).click();
    await login(b);
    const item = remote.getByRole('listitem').filter({ hasText: name }).first();
    await expect(item).toBeVisible({ timeout: 10_000 });
    await item.getByRole('button', { name: 'Laden' }).click();
    await expect(b.getByTestId('sync-status')).toHaveAttribute('data-phase', 'idle', { timeout: 20_000 });

    // ---- Gerät A: Cloud-Daten löschen (Name als Bestätigung)
    await panel.getByRole('button', { name: 'Cloud-Daten löschen …' }).click();
    const dialog = a.getByRole('dialog', { name: 'Cloud-Daten löschen' });
    const confirm = dialog.getByRole('button', { name: 'Endgültig löschen' });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel(/Kontonamen/).fill(USER);
    await confirm.click();
    await expect(dialog.getByRole('status')).toContainText('Gelöscht: 1 Projekt und 2 Bilder', { timeout: 20_000 });
    await dialog.getByRole('button', { name: 'Schließen' }).click();
    await expect(a.getByTestId('account-storage')).toContainText('0 Projekte, 0 Bilder');
    // The project stays on device A, without the cloud symbol
    const savedA = a.getByTestId('saved-projects').getByRole('listitem').filter({ hasText: name });
    await expect(savedA).toBeVisible();
    await expect(savedA.getByTestId('synced-badge')).toHaveCount(0);

    // ---- Gerät B: trennt sein Projekt beim nächsten Blick in die Cloud-Liste
    // (B may notice it already in the editor; the notice does not survive a reload, so only reload without it)
    const notice = b.getByTestId('sync-notice');
    await expect(async () => {
      if (!(await notice.isVisible())) await b.reload();
      await expect(notice).toContainText('Die Cloud-Daten wurden gelöscht', { timeout: 8000 });
    }).toPass({ timeout: 40_000 });
    const savedB = b.getByTestId('saved-projects').getByRole('listitem').filter({ hasText: name });
    await expect(savedB).toBeVisible();
    await expect(savedB.getByTestId('synced-badge')).toHaveCount(0);
    await savedB.getByRole('button', { name: 'Öffnen' }).click();
    await expect(b.getByTestId('sync-status')).toHaveAttribute('data-phase', 'off');

    // ---- Gerät A: das ZIP wieder einspielen und die lokale Kopie wieder verbinden
    await a.getByTestId('account-import-file').setInputFiles(zip);
    const importDialog = a.getByRole('dialog', { name: 'Aus ZIP wiederherstellen' });
    await expect(importDialog).toContainText('konto.zip');
    await importDialog.getByRole('button', { name: 'Importieren' }).click();
    const report = a.getByTestId('account-import-report');
    await expect(report).toContainText('1 Projekt und 2 Bilder', { timeout: 20_000 });
    await expect(report).toContainText('1 Projekt liegt auch auf diesem Gerät');
    await importDialog.getByRole('button', { name: 'Wieder verbinden' }).click();
    await expect(report).toContainText('Die Synchronisation ist für 1 Projekt auf diesem Gerät wieder an', { timeout: 20_000 });
    await importDialog.getByRole('button', { name: 'Schließen' }).click();
    await expect(a.getByTestId('account-storage')).toContainText('1 Projekt, 2 Bilder');
    await expect(savedA.getByTestId('synced-badge')).toBeVisible({ timeout: 10_000 });

    // Importing the same ZIP again changes nothing
    await a.getByTestId('account-import-file').setInputFiles(zip);
    await importDialog.getByRole('button', { name: 'Importieren' }).click();
    await expect(report).toContainText('0 Projekte und 0 Bilder', { timeout: 20_000 });
    await expect(report).toContainText('1 Projekt war schon in der Cloud');
    await importDialog.getByRole('button', { name: 'Schließen' }).click();

    await deviceA.close();
    await deviceB.close();
  });
});
