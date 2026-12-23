import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import path from 'node:path';
import { writeTestImages } from './helpers.js';

// A new version while the app is open: the page must not go on with the old one unnoticed.

const DIST = process.env.E2E_DIST ?? path.resolve(import.meta.dirname, '../dist');
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

/** The built app; every release() is a new version (other bytes in sw.js) */
async function appServer() {
  let version = 1;
  const server = http.createServer((req, res) => {
    const name = new URL(req.url!, 'http://x').pathname;
    let file = path.join(DIST, path.normalize(name));
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
    res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
    // like Cloudflare, which overwrites the no-cache of the server
    if (name === '/sw.js') res.setHeader('cache-control', 'max-age=14400');
    res.end(name === '/sw.js' ? `${fs.readFileSync(file, 'utf-8')}\n// v${version}` : fs.readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`,
    release: () => void version++,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** First visit (installs the service worker), then a page that runs under it */
async function openInstalled(page: Page, url: string) {
  await page.goto(url);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null), { timeout: 30_000 }).toBe(true);
  await page.reload();
  await page.evaluate(() => ((window as unknown as { oldPage: boolean }).oldPage = true));
}

const isOldPage = (page: Page) => page.evaluate(() => (window as unknown as { oldPage?: boolean }).oldPage === true);

/** Back from another app, more than the check pause later */
async function comeBack(page: Page) {
  await page.evaluate(() => {
    const later = Date.now() + 120_000;
    Date.now = () => later;
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

test.describe('Neue Version der App', () => {
  let server: Awaited<ReturnType<typeof appServer>>;
  let dir: string;
  test.beforeEach(async () => {
    server = await appServer();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-update-'));
  });
  test.afterEach(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('Startseite: lädt beim Zurückkehren selbst neu', async ({ page }) => {
    await openInstalled(page, server.url);
    server.release();
    await comeBack(page);
    await expect.poll(() => isOldPage(page).catch(() => true), { timeout: 30_000 }).toBe(false);
  });

  test('offenes Buch: Hinweis, Neuladen speichert vorher', async ({ page }) => {
    await openInstalled(page, server.url);
    await page.locator('input[type="file"]').first().setInputFiles(writeTestImages(dir, 2));
    await expect(page.getByRole('heading', { name: 'Buch-Template auswählen' })).toBeVisible();
    server.release();
    await comeBack(page);
    const notice = page.getByTestId('update-ready');
    await expect(notice).toBeVisible({ timeout: 30_000 });
    expect(await isOldPage(page)).toBe(true);
    await notice.getByRole('button', { name: 'Neu laden' }).click();
    await expect(page.getByTestId('continue-project')).toBeVisible({ timeout: 15_000 });
    expect(await isOldPage(page)).toBe(false);
  });
});
