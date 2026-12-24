import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { chooseLayout, goToEditStep, importImages, isolateTemplateLibrary } from './helpers.js';

test.describe('Gestalten: Einsetzen und Rückgängig', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-comfort-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test.beforeEach(async ({ page }) => {
    await isolateTemplateLibrary(page);
  });

  test('Fotos nacheinander anklicken füllt die leeren Plätze der Reihe nach', async ({ page }) => {
    await goToEditStep(page, tmpDir, 6);
    await page.locator('.sidebar [data-page="1"]').click();
    await page.getByRole('button', { name: '+ Seite hinzufügen' }).click();
    await chooseLayout(page, 'grid-2x2');
    const slots = page.getByTestId('page-preview').locator('.slot-container');
    const photos = page.getByTestId('image-sidebar').locator('.image-thumbnail');
    await expect(slots).toHaveCount(4);
    await expect(page.getByTestId('page-preview').getByTestId('slot-image')).toHaveCount(0);

    // an empty slot shows the photos
    await slots.nth(0).click();
    for (const i of [0, 1, 2, 3]) {
      await photos.nth(i).click();
      await expect(page.getByTestId('page-preview').getByTestId('slot-image')).toHaveCount(i + 1);
    }
    await expect(page.locator('.slot-active')).toHaveCount(0);
  });

  test('Rückgängig zeigt die geänderte Seite; neu generieren fragt nach und lässt sich zurücknehmen', async ({ page }) => {
    await goToEditStep(page, tmpDir, 6);
    const title = page.getByTestId('editor-page-title');
    const questions: string[] = [];
    let answer = false;
    page.on('dialog', async (dialog) => {
      questions.push(dialog.message());
      await (answer ? dialog.accept() : dialog.dismiss());
    });
    const regenerate = async () => {
      await page.getByRole('button', { name: '← Template ändern' }).click();
      await page.getByRole('button', { name: /Layout generieren/i }).click();
    };

    // nothing designed yet: no question
    await regenerate();
    await expect(title).toBeVisible();
    expect(questions).toHaveLength(0);

    await page.locator('.sidebar [data-page="2"]').click();
    await chooseLayout(page, 'grid-3x3');
    await expect(title).toContainText('3x3');
    await page.locator('.sidebar [data-page="1"]').click();
    await page.getByRole('button', { name: 'Rückgängig' }).click();
    await expect(title).toContainText('Seite 2');
    await expect(title).not.toContainText('3x3');
    await page.getByRole('button', { name: 'Wiederholen' }).click();
    await expect(title).toContainText('3x3');

    // „Abbrechen“ keeps the book
    await regenerate();
    expect(questions).toHaveLength(1);
    await expect(page.getByRole('heading', { name: 'Buch-Template auswählen' })).toBeVisible();
    answer = true;
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await page.locator('.sidebar [data-page="2"]').click();
    await expect(title).not.toContainText('3x3');
    await page.getByRole('button', { name: 'Rückgängig' }).click();
    await page.locator('.sidebar [data-page="2"]').click();
    await expect(title).toContainText('3x3');
  });

  test('Ausschnitt bei 100 % mit der Maus bis zum Bildrand schieben, dann tauschen', async ({ page }) => {
    // landscape photos in upright slots: "Füllen" cuts off the left and the right side
    const file = path.join(tmpDir, 'quer.png');
    await page.goto('/');
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 1800;
      c.height = 1200;
      const g = c.getContext('2d')!;
      g.fillStyle = '#c03020';
      g.fillRect(0, 0, 900, 1200);
      g.fillStyle = '#2040c0';
      g.fillRect(900, 0, 900, 1200);
      return c.toDataURL('image/png').split(',')[1]!;
    });
    fs.writeFileSync(file, Buffer.from(png, 'base64'));
    await importImages(page, [file]);
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await page.locator('.sidebar [data-page="1"]').click();
    await chooseLayout(page, 'grid-2x2');
    const slots = page.getByTestId('page-preview').locator('.slot-container');
    const image = slots.nth(0).getByTestId('slot-image');
    await expect(image).toHaveCount(1);
    await expect(image).toHaveCSS('object-position', '50% 50%');

    const box = (await slots.nth(0).boundingBox())!;
    const y = box.y + box.height / 2;
    const drag = async (from: number, to: number) => {
      await page.mouse.move(from, y);
      await page.mouse.down();
      await page.mouse.move(to, y, { steps: 5 });
      await page.mouse.up();
    };
    await slots.nth(0).click();
    // the image follows the pointer: 30 px of the hidden part
    await drag(box.x + 60, box.x + 90);
    const hidden = box.height * 1.5 - box.width;
    const position = async () => parseFloat(await image.evaluate((el) => getComputedStyle(el).objectPosition));
    expect(Math.abs((await position()) - (50 - (30 / hidden) * 100))).toBeLessThan(1);
    // … and stops at the edge of the image
    await drag(box.x + 10, box.x + 700);
    expect(await position()).toBe(0);
    await expect(page.locator('.sidebar [data-page="1"]').getByTestId('slot-image').first()).toHaveCSS('object-position', '0% 50%');
    await page.getByTestId('image-centre').click();
    expect(await position()).toBe(50);

    // arrow keys move the framing, too
    await slots.nth(0).click();
    await page.keyboard.press('ArrowRight');
    expect(await position()).toBe(55);

    // the selected image is swapped with the button
    await page.getByTestId('image-swap').click();
    await expect(page.getByTestId('placing-banner')).toBeVisible();
    await slots.nth(3).click();
    await expect(slots.nth(3).getByTestId('slot-image')).toHaveCount(1);
    await expect(slots.nth(0).getByTestId('slot-image')).toHaveCount(0);
  });

  test('Layout-Reiter: passende Layouts zuerst, die ganze Seite passt ins Fenster', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 800 });
    await goToEditStep(page, tmpDir, 8);
    await page.locator('.sidebar [data-page="2"]').click();
    await chooseLayout(page, 'grid-2x2');
    await page.locator('.sidebar [data-page="1"]').click();
    await page.locator('.sidebar [data-page="2"]').click();
    const photos = await page.getByTestId('page-preview').getByTestId('slot-image').count();
    expect(photos).toBeGreaterThan(0);
    const first = page.locator('.sidebar-right .layout-group').first();
    await expect(first).toContainText('Passend für');
    for (const n of await first.locator('.template-slot-count').allInnerTexts()) expect(Number(n)).toBe(photos);
    // the first layouts are visible without scrolling
    await expect(first.locator('.template-card').first()).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('page-preview')).toBeInViewport({ ratio: 1 });

    // an empty slot brings the photos back
    await page.getByTestId('page-preview').locator('.slot-container').first().click();
    await page.getByTestId('image-take-out').click();
    await expect(page.getByTestId('sidebar-tab-photos')).toContainText('1');
    await page.getByTestId('page-preview').locator('.slot-container').first().click();
    await expect(page.getByTestId('image-tray')).toBeVisible();
  });
});
