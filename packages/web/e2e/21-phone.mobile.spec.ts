import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToEditStep, isolateTemplateLibrary, writeTestImages } from './helpers.js';

// Runs in the "mobile" project (Pixel 7, touch) — see playwright.config.ts

/** Touch gesture via the DevTools protocol: one or two fingers from `from` to `to` */
async function touchMove(page: Page, from: { x: number; y: number }[], to: { x: number; y: number }[], steps = 6) {
  const cdp = await page.context().newCDPSession(page);
  const at = (t: number) => from.map((f, i) => ({ x: f.x + (to[i]!.x - f.x) * t, y: f.y + (to[i]!.y - f.y) * t, id: i }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let s = 1; s <= steps; s++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(s / steps) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** No horizontal scrolling: the page is never wider than the screen */
async function expectNoHorizontalOverflow(page: Page) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.scrollingElement!.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
}

test.describe('Smartphone', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-phone-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test.beforeEach(async ({ page }) => {
    await isolateTemplateLibrary(page);
  });

  test('alle Schritte ohne seitliches Scrollen, Schritte als große Touch-Ziele', async ({ page }) => {
    await page.goto('/');
    await expectNoHorizontalOverflow(page);
    for (const step of await page.locator('.header-step').all()) {
      const box = (await step.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
    }

    await page.locator('input[type="file"]').first().setInputFiles(writeTestImages(tmpDir, 4, 'steps'));
    await expect(page.getByRole('heading', { name: 'Buch-Template auswählen' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    // the main button stays at the bottom of the screen while the templates scroll
    const generate = page.getByRole('button', { name: /Layout generieren/i });
    await expect(generate).toBeInViewport();
    await generate.tap();

    await expect(page.getByTestId('mobile-editor')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.getByRole('button', { name: 'Exportieren →' }).tap();
    await expect(page.getByRole('heading', { name: 'Druckfertig exportieren' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expect(page.getByRole('button', { name: 'PDF exportieren' })).toBeInViewport();
  });

  test('Editor: Seite im Vollbild, Filmstreifen, Foto antippen und Platz antippen', async ({ page }) => {
    await goToEditStep(page, tmpDir, 6);
    const stage = page.getByTestId('m-stage');
    const preview = page.getByTestId('page-preview');
    // the whole page fits into the free space — no scrolling to see it
    const s = (await stage.boundingBox())!;
    const p = (await preview.boundingBox())!;
    expect(p.y).toBeGreaterThanOrEqual(s.y);
    expect(p.y + p.height).toBeLessThanOrEqual(s.y + s.height + 1);
    expect(p.width).toBeGreaterThan(s.width * 0.6);

    // pages as a film strip in the bottom sheet
    await page.getByTestId('m-tab-pages').tap();
    await page.getByTestId('page-strip').locator('[data-page="2"]').tap();
    await expect(page.getByTestId('editor-page-title')).toContainText('Seite 2/');

    // remove the photo of the first slot, the slot is empty
    const slot = preview.locator('.slot-container').first();
    await slot.tap();
    await page.getByTestId('m-tab-edit').tap();
    await page.getByTestId('m-remove-image').tap();
    await expect(slot.getByTestId('slot-image')).toHaveCount(0);

    // tap the empty slot → the photos open; tap a photo → it goes into the slot
    await slot.tap();
    const photos = page.getByTestId('m-sheet-photos');
    await expect(photos).toBeVisible();
    await photos.locator('.image-thumbnail').first().tap();
    await expect(slot.getByTestId('slot-image')).toHaveCount(1);

    // without a selected slot the photo waits for a tap on a slot
    await stage.tap({ position: { x: 3, y: 3 } });
    await photos.locator('.image-thumbnail').last().tap();
    await expect(page.getByTestId('placing-banner')).toBeVisible();
    await slot.tap();
    await expect(page.getByTestId('placing-banner')).toHaveCount(0);
    await expect(slot.getByTestId('slot-image')).toHaveCount(1);
  });

  test('Text zweimal antippen und schreiben, Bild mit zwei Fingern zoomen', async ({ page }) => {
    await goToEditStep(page, tmpDir, 3);
    // page 1 (title page) has a title text
    await page.getByTestId('m-next-page').tap();
    await page.getByTestId('m-next-page').tap();
    await expect(page.getByTestId('editor-page-title')).toContainText('Seite 1/');
    const slots = page.getByTestId('page-preview').locator('.slot-container');
    const index = await slots.evaluateAll((els) => els.findIndex((el) => el.textContent?.includes('Zweimal tippen zum Schreiben')));
    expect(index).toBeGreaterThanOrEqual(0);
    const text = slots.nth(index);
    await text.tap();
    await text.tap();
    await expect(text.locator('[contenteditable="true"]')).toBeFocused();
    await page.keyboard.type('Sommer');
    await page.getByTestId('m-tab-edit').tap(); // blur: the text is saved
    await expect(text).toContainText('Sommer');

    // select the photo, pinch it open
    const image = page.getByTestId('page-preview').locator('.slot-container').filter({ has: page.getByTestId('slot-image') }).first();
    await image.tap();
    await expect(page.getByTestId('image-zoom-value')).toHaveText('100 %');
    const b = (await image.boundingBox())!;
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    await touchMove(
      page,
      [{ x: cx - 10, y: cy }, { x: cx + 10, y: cy }],
      [{ x: cx - 40, y: cy }, { x: cx + 40, y: cy }],
    );
    const zoom = parseInt((await page.getByTestId('image-zoom-value').textContent())!, 10);
    expect(zoom).toBeGreaterThan(150);
  });

  test('Wischen blättert im Editor und in der Blättervorschau', async ({ page }) => {
    await goToEditStep(page, tmpDir, 3);
    const title = page.getByTestId('editor-page-title');
    await expect(title).toHaveText('Cover');
    const s = (await page.getByTestId('m-stage').boundingBox())!;
    const y = s.y + s.height / 2;
    await touchMove(page, [{ x: s.x + s.width * 0.85, y }], [{ x: s.x + s.width * 0.15, y }]);
    await expect(title).toHaveText('Rückseite');
    await touchMove(page, [{ x: s.x + s.width * 0.15, y }], [{ x: s.x + s.width * 0.85, y }]);
    await expect(title).toHaveText('Cover');

    await page.getByTestId('m-tab-view').click();
    await page.getByTestId('open-book-preview').click();
    const label = page.getByTestId('book-preview-label');
    await expect(label).toContainText('Umschlag');
    const st = (await page.getByTestId('book-preview-stage').boundingBox())!;
    await touchMove(page, [{ x: st.x + st.width * 0.8, y: st.y + st.height / 2 }], [{ x: st.x + st.width * 0.2, y: st.y + st.height / 2 }]);
    await expect(label).toContainText('Seite 1');
  });

  test('⌂ Zur Startseite: Projekt verlassen und fortsetzen', async ({ page }) => {
    await goToEditStep(page, tmpDir, 2);
    await page.getByTestId('m-tab-view').click();
    await page.getByTestId('m-home').click();
    await expect(page.getByRole('heading', { name: 'Neues Fotobuch erstellen' })).toBeVisible();
    await expectNoHorizontalOverflow(page);

    const cont = page.getByTestId('continue-project-open');
    await expect(cont).toBeVisible();
    await cont.click();
    await expect(page.getByTestId('m-stage')).toBeVisible();
    await expect(page.getByTestId('editor-page-title')).toHaveText('Cover');
  });
});

test.describe('Smartphone quer', () => {
  test.use({ viewport: { width: 863, height: 360 } });

  test('Werkzeuge als Spalte rechts, die Seite bleibt ganz sichtbar', async ({ page }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-land-'));
    try {
      await isolateTemplateLibrary(page);
      await goToEditStep(page, dir, 3);
      const tabs = (await page.locator('.m-tabbar').boundingBox())!;
      expect(tabs.height).toBeGreaterThan(tabs.width);
      await page.getByTestId('m-tab-pages').click();
      const stage = (await page.getByTestId('m-stage').boundingBox())!;
      const p = (await page.getByTestId('page-preview').boundingBox())!;
      expect(p.y + p.height).toBeLessThanOrEqual(stage.y + stage.height + 1);
      expect(p.x + p.width).toBeLessThanOrEqual(stage.x + stage.width + 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

test.describe('Tablet hoch', () => {
  test.use({ viewport: { width: 820, height: 1180 } });

  test('Fotos & Layout als Schublade, Foto antippen und Platz antippen', async ({ page }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-tablet-'));
    try {
      await isolateTemplateLibrary(page);
      await goToEditStep(page, dir, 3);
      // two columns: page list on the left, the photos in a drawer
      await expect(page.locator('.sidebar').first()).toBeVisible();
      const drawer = page.getByTestId('image-sidebar');
      await expect(drawer).toBeHidden();
      await page.getByTestId('open-image-drawer').tap();
      await expect(drawer).toBeVisible();
      await drawer.locator('.image-thumbnail').first().tap();
      // the drawer makes room for the tap on the slot
      await expect(drawer).toBeHidden();
      await expect(page.getByTestId('placing-banner')).toBeVisible();
      await page.getByTestId('page-preview').locator('.slot-container').first().tap();
      await expect(page.getByTestId('placing-banner')).toHaveCount(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
