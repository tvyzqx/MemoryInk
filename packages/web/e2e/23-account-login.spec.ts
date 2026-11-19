import { test, expect } from '@playwright/test';

// Account in the header against an API with MEMORYINK_AUTH=token: log in once with the token,
// log a second device in with a one-time login link (no token typing), log out to switch accounts.
//   E2E_TOKEN_WEB=http://localhost:3904  E2E_TOKEN=<token from `memoryink user add e2e`>
const WEB = process.env.E2E_TOKEN_WEB;
const TOKEN = process.env.E2E_TOKEN;

test.describe('Konto im Kopfbereich (MEMORYINK_AUTH=token)', () => {
  test.skip(!WEB || !TOKEN, 'benötigt E2E_TOKEN_WEB und E2E_TOKEN (API im token-Modus)');
  test.use({ baseURL: WEB });

  test('Anmelden, zweites Gerät per Anmeldelink, Link nur einmal gültig, Abmelden', async ({ browser }) => {
    test.setTimeout(60_000);
    // ---- Gerät A: Anmelden über den Kopfbereich
    const deviceA = await browser.newContext();
    await deviceA.grantPermissions(['clipboard-read', 'clipboard-write']);
    const a = await deviceA.newPage();
    await a.goto('/');
    await a.getByTestId('account-login').click();
    const dialog = a.getByRole('dialog', { name: 'Anmelden' });
    await dialog.getByLabel('Zugangs-Token').fill(TOKEN!);
    await dialog.getByRole('button', { name: 'Anmelden' }).click();
    const menu = a.getByTestId('account-menu');
    await expect(menu).toBeVisible({ timeout: 10_000 });
    const name = (await menu.getAttribute('aria-label'))!.replace(/^Konto /, '');
    expect(name).not.toBe('');

    // The login lasts a year (rolling)
    const cookie = (await deviceA.cookies()).find((c) => c.name === 'memoryink.sid')!;
    expect(cookie.expires * 1000 - Date.now()).toBeGreaterThan(360 * 86_400_000);

    // ---- Anmeldelink mit QR-Code
    await menu.click();
    await a.getByRole('button', { name: /Anderes Gerät anmelden/ }).click();
    await expect(a.getByRole('img', { name: 'QR-Code des Anmeldelinks' })).toBeVisible();
    const link = await a.getByLabel('Anmeldelink').inputValue();
    expect(link).toMatch(/#login=[A-Za-z0-9_-]{32}$/);

    // ---- Gerät B: Link öffnen = angemeldet, Code verschwindet aus der Adresszeile
    const deviceB = await browser.newContext();
    const b = await deviceB.newPage();
    await b.goto(link);
    await expect(b.getByTestId('account-menu')).toHaveAttribute('aria-label', `Konto ${name}`, { timeout: 10_000 });
    expect(b.url()).not.toContain('login=');

    // ---- Gerät C: derselbe Link ein zweites Mal → abgelehnt
    const deviceC = await browser.newContext();
    const c = await deviceC.newPage();
    const alert = c.waitForEvent('dialog');
    await c.goto(link);
    const message = await alert;
    expect(message.message()).toContain('abgelaufen oder wurde schon benutzt');
    await message.dismiss();
    await expect(c.getByTestId('account-login')).toBeVisible();

    // ---- Gerät B: Abmelden → Anmelden-Knopf, A bleibt angemeldet
    await b.getByTestId('account-menu').click();
    await b.getByRole('button', { name: 'Abmelden' }).click();
    await expect(b.getByTestId('account-login')).toBeVisible({ timeout: 10_000 });
    await a.reload();
    await expect(a.getByTestId('account-menu')).toBeVisible();

    await Promise.all([deviceA.close(), deviceB.close(), deviceC.close()]);
  });
});
