import { test, expect, type Route } from '@playwright/test';
import { createTestJpeg } from './fixtures/create-test-image.js';

// Album/folder import from photo services, against mocked servers: the originals are
// downloaded into the project (IndexedDB), and a new project is named after the album/folder.

const jpeg = createTestJpeg();

test.describe('Album- und Ordner-Import', () => {
  test('immich: Album wählen, einzelne Bilder abwählen, Originale importieren', async ({ page }) => {
    const downloads: string[] = [];
    await page.route('**/api/immich/albums', (route) =>
      route.fulfill({
        json: [
          { id: 'al1', albumName: 'Norwegen 2026', assetCount: 4, albumThumbnailAssetId: 'as1', startDate: '2026-06-02T10:00:00Z', endDate: '2026-08-20T10:00:00Z' },
          { id: 'al2', albumName: 'Leeres Album', assetCount: 0 },
        ],
      }),
    );
    await page.route('**/api/immich/albums/*/assets', (route) =>
      route.fulfill({
        json: route.request().url().includes('/al1/')
          ? [
              { id: 'as1', type: 'IMAGE', originalFileName: 'fjord.jpg', originalMimeType: 'image/jpeg' },
              { id: 'as2', type: 'IMAGE', originalFileName: 'IMG_0002.HEIC', originalMimeType: 'image/heic' },
              { id: 'as3', type: 'IMAGE', originalFileName: 'boot.jpg', originalMimeType: 'image/jpeg' },
              { id: 'as4', type: 'IMAGE', originalFileName: 'regen.jpg', originalMimeType: 'image/jpeg' },
            ]
          : [],
      }),
    );
    await page.route('**/api/immich/assets/**', (route) => {
      const url = new URL(route.request().url());
      if (!url.pathname.endsWith('/thumbnail') || url.searchParams.get('size') !== 'thumbnail') {
        downloads.push(url.pathname.split('/assets/')[1] + url.search);
      }
      return route.fulfill({ body: jpeg, contentType: 'image/jpeg' });
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'immich', exact: true }).click();
    await page.getByPlaceholder('https://foto.example.de').fill('https://immich.test');
    await page.getByPlaceholder('API-Schlüssel').fill('key');
    await page.getByRole('button', { name: 'Verbinden' }).click();

    const album = page.getByRole('button', { name: /Norwegen 2026/ });
    await expect(album).toContainText('4 Bilder');
    await expect(album).toContainText('2026');
    await album.click();

    await expect(page.getByText('4 von 4 gewählt')).toBeVisible();
    const grid = page.getByRole('group', { name: 'Bilder im Album' });
    await grid.getByRole('button', { name: 'regen.jpg' }).click();
    await expect(grid.getByRole('button', { name: 'regen.jpg' })).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('button', { name: '3 Bilder importieren' }).click();

    await expect(page.getByRole('heading', { name: 'Buch-Template auswählen' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('3 Bilder werden automatisch auf Seiten verteilt')).toBeVisible();
    // Project named after the album (the name field still had the default)
    await expect(page.locator('header')).toContainText('Norwegen 2026');
    // JPEGs as originals, the HEIC as full-size JPEG rendition; the deselected one not at all
    expect(downloads.sort()).toEqual(['as1/original', 'as2/thumbnail?size=fullsize', 'as3/original']);

    // The originals are stored locally (IndexedDB): still there after a reload
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(page.getByText(/Seiten \(\d+\)/)).toBeVisible();
    await page.waitForTimeout(1200); // auto-save is debounced
    await page.reload();
    const saved = page.getByTestId('saved-projects');
    await saved.getByRole('listitem').filter({ hasText: 'Norwegen 2026' }).getByRole('button', { name: 'Öffnen' }).click();
    await expect(page.getByText(/Seiten \(\d+\)/)).toBeVisible();
    for (const name of ['fjord.jpg', 'IMG_0002.jpg', 'boot.jpg']) {
      const thumb = page.locator(`.image-grid [title="${name}"]`);
      await thumb.scrollIntoViewIfNeeded();
      await expect(thumb).toHaveAttribute('style', /blob:/);
    }
  });

  test('immich: Bibliothek nach Inhalt, Zeitraum und Person durchsuchen und importieren', async ({ page }) => {
    const searches: Array<Record<string, unknown>> = [];
    await page.route('**/api/immich/albums', (route) => route.fulfill({ json: [{ id: 'al1', albumName: 'Sommer', assetCount: 2 }] }));
    await page.route('**/api/immich/status', (route) =>
      route.fulfill({
        json: {
          url: 'https://immich.test',
          keyHint: '…1234',
          source: 'headers',
          keyName: 'MemoryInk',
          permissions: ['asset.read', 'asset.view', 'asset.download', 'album.read'],
          missing: [],
          missingOptional: ['person.read'],
        },
      }),
    );
    await page.route('**/api/immich/people', (route) =>
      route.fulfill({ json: [{ id: '22222222-2222-4222-8222-222222222222', name: 'Anna' }, { id: '33333333-3333-4333-8333-333333333333', name: 'Ben' }] }),
    );
    await page.route('**/api/immich/cities', (route) => route.fulfill({ json: ['Kiel'] }));
    await page.route('**/api/immich/search', async (route) => {
      searches.push(route.request().postDataJSON());
      await route.fulfill({
        json: {
          mode: 'smart',
          truncated: false,
          assets: [
            { id: 'sa1', type: 'IMAGE', originalFileName: 'strand1.jpg', originalMimeType: 'image/jpeg' },
            { id: 'sa2', type: 'IMAGE', originalFileName: 'strand2.jpg', originalMimeType: 'image/jpeg' },
            { id: 'sa3', type: 'IMAGE', originalFileName: 'hund.jpg', originalMimeType: 'image/jpeg' },
          ],
        },
      });
    });
    await page.route('**/api/immich/assets/**', (route) => route.fulfill({ body: jpeg, contentType: 'image/jpeg' }));

    await page.goto('/');
    await page.getByRole('button', { name: 'immich', exact: true }).click();
    await page.getByPlaceholder('https://foto.example.de').fill('https://immich.test');
    await page.getByPlaceholder('API-Schlüssel').fill('key');
    await page.getByRole('button', { name: 'Verbinden' }).click();

    await expect(page.getByTestId('immich-connection')).toContainText('immich.test · in diesem Browser');
    await expect(page.getByTestId('immich-permissions')).toContainText('person.read');

    await page.getByRole('tab', { name: 'Suchen' }).click();
    // Without a criterion nothing is sent
    await page.getByRole('button', { name: 'Suchen', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('mindestens ein Suchkriterium');
    expect(searches).toHaveLength(0);

    await page.getByLabel('Bildinhalt').fill('Strand');
    await page.getByLabel('Von').fill('2024-06-01');
    await page.getByLabel('Bis').fill('2024-08-31');
    await page.getByRole('group', { name: 'Personen' }).getByRole('button', { name: 'Anna' }).click();
    await page.getByRole('button', { name: 'Suchen', exact: true }).click();

    await expect(page.getByText('3 von 3 gewählt')).toBeVisible();
    expect(searches).toHaveLength(1);
    expect(searches[0]).toEqual(
      expect.objectContaining({ query: 'Strand', personIds: ['22222222-2222-4222-8222-222222222222'] }),
    );
    expect(String(searches[0]!.takenAfter)).toMatch(/^2024-0[56]-/);
    expect(String(searches[0]!.takenBefore)).toMatch(/^2024-0[89]-/);

    const grid = page.getByRole('group', { name: 'Gefundene Bilder' });
    await grid.getByRole('button', { name: 'hund.jpg' }).click();
    await page.getByRole('button', { name: '2 Bilder importieren' }).click();

    await expect(page.getByRole('heading', { name: 'Buch-Template auswählen' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('2 Bilder werden automatisch auf Seiten verteilt')).toBeVisible();
    // Project named after the search
    await expect(page.locator('header')).toContainText('Strand · Anna');
  });

  test('WebDAV: Ordner mit Unterordnern importieren', async ({ page }) => {
    const gets: string[] = [];
    let auth = '';
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, PROPFIND, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Depth, Content-Type',
    };
    const entry = (href: string, opts: { dir?: boolean; type?: string } = {}) =>
      `<d:response><d:href>${href}</d:href><d:propstat><d:prop>` +
      (opts.dir ? '<d:resourcetype><d:collection/></d:resourcetype>' : `<d:resourcetype/><d:getcontenttype>${opts.type ?? 'image/jpeg'}</d:getcontenttype><d:getcontentlength>${jpeg.length}</d:getcontentlength>`) +
      '</d:prop></d:propstat></d:response>';
    const listing: Record<string, string[]> = {
      '/dav/Urlaub%20Rom/': [
        entry('/dav/Urlaub%20Rom/', { dir: true }),
        entry('/dav/Urlaub%20Rom/Tag%202/', { dir: true }),
        entry('/dav/Urlaub%20Rom/forum.jpg'),
        entry('/dav/Urlaub%20Rom/kolosseum.png', { type: 'image/png' }),
        entry('/dav/Urlaub%20Rom/notizen.txt', { type: 'text/plain' }),
      ],
      '/dav/Urlaub%20Rom/Tag%202/': [entry('/dav/Urlaub%20Rom/Tag%202/', { dir: true }), entry('/dav/Urlaub%20Rom/Tag%202/vatikan.jpg')],
    };

    await page.route('https://dav.example.test/**', async (route: Route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      if (request.method() === 'PROPFIND') {
        auth = (await request.headerValue('authorization')) ?? '';
        const items = listing[url.pathname];
        if (!items) return route.fulfill({ status: 404, headers: cors });
        return route.fulfill({
          status: 207,
          headers: { ...cors, 'Content-Type': 'application/xml' },
          body: `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${items.join('')}</d:multistatus>`,
        });
      }
      gets.push(decodeURIComponent(url.pathname));
      return route.fulfill({ headers: cors, body: jpeg, contentType: url.pathname.endsWith('.png') ? 'image/png' : 'image/jpeg' });
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'WebDAV / iCloud', exact: true }).click();
    await page.getByLabel('WebDAV-URL').fill('https://dav.example.test/dav/Urlaub%20Rom');
    await page.getByLabel('Benutzername').fill('jörg');
    await page.getByLabel('Passwort').fill('geheim');
    await page.getByRole('button', { name: 'Verbinden' }).click();

    await expect(page.getByText('📁 Urlaub Rom')).toBeVisible();
    await expect(page.getByText('2 von 2 gewählt')).toBeVisible();
    await expect(page.getByRole('button', { name: '📁 Tag 2' })).toBeVisible();
    // UTF-8 credentials as Basic auth
    expect(Buffer.from(auth.replace('Basic ', ''), 'base64').toString('utf8')).toBe('jörg:geheim');

    await page.getByLabel('Bilder aus Unterordnern mit importieren').check();
    await page.getByRole('button', { name: '2 + Unterordner importieren' }).click();

    await expect(page.getByRole('heading', { name: 'Buch-Template auswählen' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('3 Bilder werden automatisch auf Seiten verteilt')).toBeVisible();
    await expect(page.locator('header')).toContainText('Urlaub Rom');
    expect(gets).toContain('/dav/Urlaub Rom/Tag 2/vatikan.jpg');
    expect(gets).not.toContain('/dav/Urlaub Rom/notizen.txt');
  });

  test('WebDAV: abgelehnte Anmeldung wird verständlich gemeldet', async ({ page }) => {
    await page.route('https://dav.example.test/**', (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'PROPFIND', 'Access-Control-Allow-Headers': '*' } })
        : route.fulfill({ status: 401, headers: { 'Access-Control-Allow-Origin': '*' } }),
    );
    await page.goto('/');
    await page.getByRole('button', { name: 'WebDAV / iCloud', exact: true }).click();
    await page.getByLabel('WebDAV-URL').fill('https://dav.example.test/dav/');
    await page.getByRole('button', { name: 'Verbinden' }).click();
    await expect(page.getByText('Anmeldung abgelehnt. Bitte Benutzername und Passwort prüfen.')).toBeVisible();
  });
});
