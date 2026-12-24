import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { createTestJpegWithExif } from './fixtures/create-test-image.js';
import { importImages, isolateTemplateLibrary, openDistribute } from './helpers.js';

const BERLIN = { latitude: 52.52, longitude: 13.405 };
const HAMBURG = { latitude: 53.55, longitude: 9.99 };

test.describe('Kapitel nach Tag und Ort', () => {
  let tmpDir: string;
  let files: string[];

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-chapters-'));
    const photos: [string, string, typeof BERLIN][] = [
      ['a', '2025:07:12 09:00:00', BERLIN],
      ['b', '2025:07:12 10:00:00', BERLIN],
      ['c', '2025:07:12 11:00:00', BERLIN],
      ['d', '2025:07:13 09:00:00', BERLIN],
      ['e', '2025:07:13 10:00:00', BERLIN],
      ['f', '2025:07:14 09:00:00', HAMBURG],
    ];
    files = photos.map(([name, date, gps]) => {
      const file = path.join(tmpDir, `${name}.jpg`);
      fs.writeFileSync(file, createTestJpegWithExif(date, gps));
      return file;
    });
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test.beforeEach(async ({ page }) => {
    await isolateTemplateLibrary(page);
  });

  test('Buch in Kapitel gliedern, im Editor umstellen und auflösen', async ({ page }) => {
    await importImages(page, files, 'Sommerreise');

    const choice = page.getByTestId('chapter-choice');
    await expect(choice).toContainText('3 Kapitel – eins pro Aufnahmetag');
    await expect(choice).toContainText('2 Kapitel – neu ab ~25 km');
    await page.getByTestId('chapter-mode-day').check();
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(page.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 5000 });

    // the fixed pages of the book template come first, the remaining photos form chapters
    const badges = page.getByTestId('chapter-start');
    await expect(badges.first()).toBeVisible();
    const dayChapters = await badges.count();
    expect(dayChapters).toBeGreaterThanOrEqual(2);
    await expect(badges.last()).toHaveAttribute('title', 'Kapitel: Montag, 14. Juli 2025');

    const panel = page.getByTestId('distribute-panel');
    await openDistribute(page);
    await page.getByTestId('chapters-place').click();
    await expect(panel).toContainText('2 Kapitel angelegt');
    await expect(badges).toHaveCount(2);
    await expect(badges.last()).toHaveAttribute('title', 'Kapitel: 14. Juli 2025');

    await page.getByTestId('chapters-dissolve').click();
    await expect(panel).toContainText('Kapitel aufgelöst');
    await expect(badges).toHaveCount(0);

    await page.getByTitle(/Rückgängig/i).click();
    await expect(badges).toHaveCount(2);
  });
});
