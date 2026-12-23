import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToExportStep } from './helpers.js';

// Export against an API with MEMORYINK_AUTH=token.
// Needs a second web build pointing to that API:
//   E2E_TOKEN_WEB=http://localhost:3904  (web preview, VITE_API_URL = token API)
//   E2E_TOKEN=<token from `memoryink user add e2e`>
const WEB = process.env.E2E_TOKEN_WEB;
const TOKEN = process.env.E2E_TOKEN;

test.describe('Anmeldung (MEMORYINK_AUTH=token)', () => {
  test.skip(!WEB || !TOKEN, 'benötigt E2E_TOKEN_WEB und E2E_TOKEN (API im token-Modus)');
  test.use({ baseURL: WEB });

  let tmpDir: string;
  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-auth-'));
  });
  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('meldet sich mit Token an und exportiert', async ({ page, browser }) => {
    test.setTimeout(180_000);
    await goToExportStep(page, tmpDir);
    await page.getByRole('button', { name: 'Auf dem Server' }).click();

    await expect(page.getByTestId('export-login-status')).toContainText('verlangt eine Anmeldung');
    await page.getByRole('button', { name: 'Anmelden und exportieren' }).click();

    const dialog = page.getByRole('dialog', { name: 'Beim Export-Server anmelden' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Zugangs-Token').fill('mi_falsch');
    await dialog.getByRole('button', { name: 'Anmelden' }).click();
    await expect(dialog.getByRole('alert')).toContainText('ungültig');

    await dialog.getByLabel('Zugangs-Token').fill(TOKEN!);
    await dialog.getByRole('button', { name: 'Anmelden' }).click();
    await expect(dialog).toBeHidden();

    // The export continues after the login
    const result = page.getByTestId('export-result');
    await expect(result).toBeVisible({ timeout: 150_000 });
    await expect(page.getByTestId('export-login-status')).toContainText('Angemeldet als e2e');

    // Downloads only with the session
    const href = await result.getByRole('link', { name: /Prüfbericht/ }).getAttribute('href');
    expect((await page.request.get(href!)).status()).toBe(200);
    const stranger = await browser.newContext();
    expect((await stranger.request.get(href!)).status()).toBe(401);
    await stranger.close();

    // Reload: the session survives, logout ends it
    await page.reload();
    await goToExportStep(page, tmpDir);
    await expect(page.getByTestId('export-login-status')).toContainText('Angemeldet als e2e');
    await page.getByRole('button', { name: 'Abmelden' }).click();
    await expect(page.getByTestId('export-login-status')).toContainText('verlangt eine Anmeldung');
    expect((await page.request.get(href!)).status()).toBe(401);
  });
});
