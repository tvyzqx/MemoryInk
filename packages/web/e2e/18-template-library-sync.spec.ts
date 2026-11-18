import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToTemplateStep } from './helpers.js';

// Template library (own page templates and book templates) synced with the account between two
// "devices" (browser contexts) against an API with MEMORYINK_AUTH=token — same setup as 11-cloud-sync:
//   E2E_TOKEN_WEB=http://localhost:3904  E2E_TOKEN=<token>  (E2E_TOKEN_API, default http://localhost:3903)
const WEB = process.env.E2E_TOKEN_WEB;
const TOKEN = process.env.E2E_TOKEN;
const API = process.env.E2E_TOKEN_API ?? 'http://localhost:3903';

/** Log the context in (the session cookie of the API is shared by every page of the context) */
async function login(context: BrowserContext) {
  const res = await context.request.post(`${API}/session`, {
    headers: { 'X-MemoryInk-Client': 'web' },
    data: { token: TOKEN },
  });
  expect(res.ok(), 'Anmeldung an der Token-API').toBe(true);
}

type Session = Awaited<ReturnType<BrowserContext['storageState']>>;
let session: Session | null = null;

/** A logged-in "device": one login per worker (the API allows 10 logins per minute and IP) */
async function device(browser: Browser): Promise<BrowserContext> {
  if (!session) {
    const first = await browser.newContext();
    await login(first);
    session = await first.storageState();
    await first.close();
  }
  return browser.newContext({ storageState: { cookies: session.cookies, origins: [] } });
}

function stored<T>(page: Page, key: string): Promise<T[]> {
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]'), key);
}

test.describe('Vorlagen-Bibliothek mit dem Konto (MEMORYINK_AUTH=token)', () => {
  test.skip(!WEB || !TOKEN, 'benötigt E2E_TOKEN_WEB und E2E_TOKEN (API im token-Modus)');
  test.use({ baseURL: WEB });

  let tmpDir: string;
  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-library-'));
  });
  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('Seitenvorlage mit Farbe und Rand und Buch-Template mit Rückseite kommen auf das zweite Gerät', async ({ browser }) => {
    test.setTimeout(120_000);
    const stamp = Date.now();
    const pageName = `Rand-Vorlage ${stamp}`;
    const bookName = `Buch mit Rückseite ${stamp}`;

    // ---- Gerät A: Seitenvorlage mit Seitenfarbe und Rand
    const deviceA = await device(browser);
    const a = await deviceA.newPage();
    a.on('dialog', (d) => d.accept());
    await goToTemplateStep(a, tmpDir, 3);
    await a.getByRole('button', { name: '+ Eigene Seitenvorlage' }).click();
    await expect(a.getByRole('heading', { name: 'Template-Editor' })).toBeVisible();

    const canvas = a.locator('.konvajs-content canvas').first();
    const box = (await canvas.boundingBox())!;
    const at = (x: number, y: number) => ({ x: box.x + (x / 100) * box.width, y: box.y + (y / 100) * box.height });
    const from = at(20, 20);
    const to = at(60, 70);
    await a.mouse.move(from.x, from.y);
    await a.mouse.down();
    await a.mouse.move(to.x, to.y, { steps: 5 });
    await a.mouse.up();
    await expect(a.getByText('Slot-Eigenschaften')).toBeVisible();

    await a.getByTestId('template-background-toggle').check();
    await a.getByTestId('template-background').fill('#336699');
    await a.getByTestId('template-margin').fill('8');
    await a.getByTestId('fit-into-margin').click();
    await a.locator('input[type="text"]').first().fill(pageName);
    await a.getByTestId('template-save').click();

    // in the account library (bundled push after about 2 s)
    await expect
      .poll(
        async () => {
          const res = await deviceA.request.get(`${API}/sync/library`);
          const body = (await res.json()) as { library: { pageTemplates: Array<{ name: string }> } };
          return body.library.pageTemplates.find((t) => t.name === pageName) ?? null;
        },
        { timeout: 15_000 },
      )
      .toMatchObject({ background: '#336699', margin: 8, slots: [{ x: 8, y: 8, width: 84, height: 84 }] });

    // ---- Gerät A: Buch-Template mit Rückseite
    await a.getByRole('button', { name: '← Zurück' }).click();
    await a.locator('.template-card', { hasText: 'Reise Klassik' }).getByRole('button', { name: 'Anpassen' }).click();
    await a.getByTestId('book-template-name').fill(bookName);
    // built-in book templates have the back cover „Rückseite“; replace it with the own template
    await expect(a.getByTestId('book-template-back-cover')).toContainText('Rückseite ändern');
    await a.getByTestId('book-template-pick-back-cover').click();
    await a.getByTestId('book-template-palette-item').filter({ hasText: pageName }).click();
    await expect(a.getByTestId('book-template-back-cover')).toContainText(pageName);
    await a.getByTestId('book-template-save').click();
    await expect(a.getByRole('status')).toContainText('Gespeichert');
    await expect
      .poll(
        async () => {
          const body = (await (await deviceA.request.get(`${API}/sync/library`)).json()) as {
            library: { bookTemplates: Array<{ name: string; backCoverTemplateId?: string }> };
          };
          return body.library.bookTemplates.find((t) => t.name === bookName)?.backCoverTemplateId ?? null;
        },
        { timeout: 15_000 },
      )
      .toMatch(/^custom-/);

    // ---- Gerät B: bekommt beide Vorlagen
    const deviceB = await device(browser);
    const b = await deviceB.newPage();
    b.on('dialog', (d) => d.accept());
    await b.goto('/');
    await expect
      .poll(async () => (await stored<{ name: string }>(b, 'memoryink:book-templates')).some((t) => t.name === bookName), {
        timeout: 15_000,
      })
      .toBe(true);
    const pages = await stored<{ name: string; background?: string; margin?: number }>(b, 'memoryink:templates');
    expect(pages.find((t) => t.name === pageName)).toMatchObject({ background: '#336699', margin: 8 });

    // Layout mit dem Buch-Template: die Rückseite trägt die eigene Vorlage
    await goToTemplateStep(b, tmpDir, 4);
    const own = b.getByTestId('own-book-template-card').filter({ hasText: bookName });
    await own.click();
    await b.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(b.getByTitle(/Rückgängig/i)).toBeVisible();
    await expect(b.getByText('Rückseite', { exact: true }).first()).toBeVisible();

    // ---- Gerät B löscht die Seitenvorlage, Gerät A übernimmt das
    await b.getByRole('button', { name: '← Template ändern' }).click();
    await b.getByRole('button', { name: '+ Eigene Seitenvorlage' }).click();
    const item = b.getByTestId('template-library-item').filter({ hasText: pageName });
    await item.getByRole('button', { name: `${pageName} löschen` }).click();
    await expect(item).toHaveCount(0);
    await expect
      .poll(
        async () => {
          const body = (await (await deviceA.request.get(`${API}/sync/library`)).json()) as { library: { pageTemplates: Array<{ name: string }> } };
          return body.library.pageTemplates.some((t) => t.name === pageName);
        },
        { timeout: 15_000 },
      )
      .toBe(false);
    await a.reload();
    await expect
      .poll(async () => (await stored<{ name: string }>(a, 'memoryink:templates')).some((t) => t.name === pageName), {
        timeout: 15_000,
      })
      .toBe(false);

    await deviceA.close();
    await deviceB.close();
  });

  test('Konflikt-Kopie: auf zwei Geräten geändert, im Konto eine Fassung wählen', async ({ browser }) => {
    test.setTimeout(120_000);
    const stamp = Date.now();
    const id = `custom-conflict-${stamp}`;
    const name = `Konflikt ${stamp}`;
    const template = (x: number) => ({
      id,
      name,
      category: 'custom',
      slots: [{ id: 's', type: 'image', x, y: 0, width: 50, height: 50 }],
    });
    type Lib = { library: { pageTemplates: Array<{ id: string; name: string; conflictOf?: string; slots: Array<{ x: number }> }> } };
    const serverLibrary = async (context: BrowserContext) => ((await (await context.request.get(`${API}/sync/library`)).json()) as Lib).library;
    const setLocal = (p: Page, x: number) =>
      p.evaluate(
        ({ t, key }) => {
          const list = JSON.parse(localStorage.getItem(key) ?? '[]') as Array<{ id: string }>;
          localStorage.setItem(key, JSON.stringify([...list.filter((e) => e.id !== t.id), t]));
        },
        { t: template(x), key: 'memoryink:templates' },
      );

    const deviceA = await device(browser);
    const deviceB = await device(browser);
    const a = await deviceA.newPage();
    const b = await deviceB.newPage();
    b.on('dialog', (d) => d.accept());

    // wait for the first library sync of a page (it writes the library and would undo a change)
    const firstSync = (p: Page) =>
      expect.poll(() => p.evaluate(() => localStorage.getItem('memoryink:library-sync') !== null), { timeout: 15_000 }).toBe(true);

    // A creates the template, B gets it (both now share the same base)
    await a.goto('/');
    await firstSync(a);
    await setLocal(a, 0);
    await a.reload();
    await expect.poll(async () => (await serverLibrary(deviceA)).pageTemplates.some((t) => t.id === id), { timeout: 15_000 }).toBe(true);
    await b.goto('/');
    await expect.poll(async () => (await stored<{ id: string }>(b, 'memoryink:templates')).some((t) => t.id === id), { timeout: 15_000 }).toBe(true);

    // B changes it offline, A changes it differently and syncs
    await b.route('**/sync/library', (route) => route.abort());
    await setLocal(b, 10);
    await b.reload();
    await setLocal(a, 20);
    await a.reload();
    await expect
      .poll(async () => (await serverLibrary(deviceA)).pageTemplates.find((t) => t.id === id)?.slots[0]?.x, { timeout: 15_000 })
      .toBe(20);

    // B comes back online: its version is kept as a conflict copy
    await b.unroute('**/sync/library');
    await b.reload();
    await expect(b.getByTestId('sync-notice')).toContainText('Eigene Vorlagen', { timeout: 15_000 });
    await expect(b.getByTestId('account-templates-conflicts')).toBeVisible({ timeout: 15_000 });
    await b.getByTestId('account-templates-manage').click();
    const dialog = b.getByTestId('template-library');
    const conflict = dialog.getByTestId('template-conflict').filter({ hasText: name });
    await expect(conflict).toHaveCount(1);
    await expect(conflict).toContainText('Fassung des anderen Geräts');
    await conflict.getByTestId('conflict-keep-copy').click();
    await expect(conflict).toHaveCount(0);
    await expect(dialog.getByTestId('library-page-template').filter({ hasText: name })).toHaveCount(1);

    // the chosen version keeps the id on the server, the copy is gone
    await expect
      .poll(
        async () =>
          (await serverLibrary(deviceA)).pageTemplates
            .filter((t) => t.name.startsWith(name))
            .map((t) => [t.id, t.slots[0]?.x, t.conflictOf ?? null]),
        { timeout: 15_000 },
      )
      .toEqual([[id, 10, null]]);

    // clean up
    await dialog.getByRole('button', { name: `„${name}“ löschen` }).click();
    await expect.poll(async () => (await serverLibrary(deviceA)).pageTemplates.some((t) => t.id === id), { timeout: 15_000 }).toBe(false);
    await deviceA.close();
    await deviceB.close();
  });
});
