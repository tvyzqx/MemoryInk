import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { chooseLayout, goToEditStep, isolateTemplateLibrary, openSidebarTab } from './helpers.js';

/** Content page 1 with the "Zwei Querformat" template and an image in both slots */
async function pageWithTwoImages(page: Page, dir: string) {
  await goToEditStep(page, dir, 2);
  await page.locator('[data-page="1"]').click();
  await chooseLayout(page, 'two-landscape');
  const preview = page.getByTestId('page-preview');
  const slots = preview.locator('.slot-container');
  await expect(slots).toHaveCount(2);
  const thumbs = page.locator('.image-grid .image-thumbnail');
  await openSidebarTab(page, 'photos');
  for (const i of [0, 1]) {
    await thumbs.nth(i).scrollIntoViewIfNeeded();
    await thumbs.nth(i).dragTo(slots.nth(i));
    await expect(slots.nth(i).getByTestId('slot-image')).toHaveCount(1);
  }
  return { preview, slots };
}

const src = (slot: ReturnType<Page['locator']>) => slot.getByTestId('slot-image').getAttribute('src');

test.describe('Editor-Ausbau', () => {
  test.beforeEach(async ({ page }) => {
    await isolateTemplateLibrary(page);
  });

  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-editor-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('Bilder zwischen Bildplätzen tauschen und rückgängig machen', async ({ page }) => {
    const { slots } = await pageWithTwoImages(page, tmpDir);
    const [a, b] = [await src(slots.nth(0)), await src(slots.nth(1))];
    expect(a).not.toBe(b);

    await slots.nth(0).dragTo(slots.nth(1));
    await expect.poll(() => src(slots.nth(0))).toBe(b);
    await expect.poll(() => src(slots.nth(1))).toBe(a);

    await page.keyboard.press('Control+z');
    await expect.poll(() => src(slots.nth(0))).toBe(a);
  });

  test('Seite duplizieren fügt die Kopie dahinter ein', async ({ page }) => {
    const { slots } = await pageWithTwoImages(page, tmpDir);
    const first = await src(slots.nth(0));
    const count = await page.locator('.page-thumbnail[data-page]').count();

    await page.getByTestId('duplicate-page').click();
    await expect(page.getByText(/Seite 2 von/)).toBeVisible();
    await expect(page.locator('.page-thumbnail[data-page]')).toHaveCount(count + 1);
    await expect.poll(() => src(page.getByTestId('page-preview').locator('.slot-container').nth(0))).toBe(first);
  });

  test('Seitenfarbe setzen und auf die Vorlage zurücksetzen', async ({ page }) => {
    await goToEditStep(page, tmpDir, 1);
    await page.locator('[data-page="1"]').click();
    const preview = page.getByTestId('page-preview');
    const before = await preview.evaluate((el) => getComputedStyle(el).backgroundColor);

    await page.getByTestId('page-color').fill('#336699');
    await expect(preview).toHaveCSS('background-color', 'rgb(51, 102, 153)');
    // the miniature in the page list shows the colour as well
    await expect(page.locator('.page-thumbnail[data-page="1"] .page-miniature')).toHaveCSS('background-color', 'rgb(51, 102, 153)');

    await page.getByTestId('page-color-reset').click();
    await expect(preview).toHaveCSS('background-color', before);
    await expect(page.getByTestId('page-color-reset')).toBeHidden();
  });

  test('Bild drehen, spiegeln und Sepia — bleibt nach dem Neuladen', async ({ page }) => {
    const { slots } = await pageWithTwoImages(page, tmpDir);
    await slots.nth(0).click();
    const toolbar = page.getByTestId('image-toolbar');
    await expect(toolbar).toBeVisible();

    await toolbar.getByTestId('image-rotate-right').click();
    await toolbar.getByTestId('image-flip').click();
    await toolbar.getByTestId('image-filter').selectOption('sepia');

    const img = slots.nth(0).getByTestId('slot-image');
    await expect(img).toHaveAttribute('style', /scaleX\(-1\) rotate\(90deg\)/);
    await expect(img.locator('..')).toHaveAttribute('style', /filter: sepia\(1\)/);
    // the rotated image still covers the whole slot
    const slotBox = (await slots.nth(0).boundingBox())!;
    const imgBox = (await img.boundingBox())!;
    expect(imgBox.width).toBeGreaterThanOrEqual(slotBox.width - 1);
    expect(imgBox.height).toBeGreaterThanOrEqual(slotBox.height - 1);

    // auto-save, then reopen the project from the start screen
    await page.waitForTimeout(800);
    await page.reload();
    await page.getByTestId('saved-projects').getByRole('button', { name: 'Öffnen' }).first().click();
    await page.locator('[data-page="1"]').click();
    const reopened = page.getByTestId('page-preview').locator('.slot-container').nth(0).getByTestId('slot-image');
    await expect(reopened).toHaveAttribute('style', /scaleX\(-1\) rotate\(90deg\)/);
    await expect(reopened.locator('..')).toHaveAttribute('style', /filter: sepia\(1\)/);

    await page.getByTestId('page-preview').locator('.slot-container').nth(0).click();
    await page.getByTestId('image-edits-reset').click();
    await expect(reopened).not.toHaveAttribute('style', /rotate/);
  });

  test('Einpassung per Auswahl und Zoom-Regler', async ({ page }) => {
    const { slots } = await pageWithTwoImages(page, tmpDir);
    await slots.nth(0).click();
    const toolbar = page.getByTestId('image-toolbar');
    const img = slots.nth(0).getByTestId('slot-image');
    await expect(toolbar.getByTestId('image-fit')).toHaveValue('cover');

    // zoom slider = mouse wheel: scales the image box, the dpi badge follows
    const zoom = toolbar.getByTestId('image-zoom');
    await zoom.fill('200');
    await expect(toolbar.getByTestId('image-zoom-value')).toHaveText('200 %');
    await expect(img.locator('..')).toHaveAttribute('style', /scale\(2\)/);
    await expect(slots.nth(0).locator('.slot-zoom-level')).toHaveText('200%');

    // "Ganz zeigen": contain, zoom has no effect (like the export)
    await toolbar.getByTestId('image-fit').selectOption('contain');
    await expect(img).toHaveCSS('object-fit', 'contain');
    await expect(zoom).toBeDisabled();
    await expect(img.locator('..')).not.toHaveAttribute('style', /scale\(/);

    await page.keyboard.press('Control+z');
    await expect(img).toHaveCSS('object-fit', 'cover');
  });

  test('Zoom und Ausschnitt per Tastatur, Zentrieren, Rückgängig', async ({ page }) => {
    const { slots } = await pageWithTwoImages(page, tmpDir);
    await slots.nth(0).click();
    const toolbar = page.getByTestId('image-toolbar');
    const box = slots.nth(0).getByTestId('slot-image').locator('..');
    const centre = toolbar.getByTestId('image-centre');
    await expect(centre).toBeDisabled();

    // + zooms in 10 % per key, the arrow keys move the framing instead of turning the page
    for (let i = 0; i < 5; i++) await page.keyboard.press('+');
    await expect(toolbar.getByTestId('image-zoom-value')).toHaveText('150 %');
    await expect(box).toHaveAttribute('style', /scale\(1\.5\) translate\(0%, 0%\)/);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(box).not.toHaveAttribute('style', /translate\(0%, 0%\)/);
    await expect(page.locator('[data-page="1"]')).toHaveClass(/selected/);
    await expect(centre).toBeEnabled();
    await centre.click();
    await expect(box).toHaveAttribute('style', /translate\(0%, 0%\)/);

    // − zooms out, 0 resets and centres; Ctrl+Z undoes it
    await slots.nth(0).click();
    await page.keyboard.press('-');
    await expect(toolbar.getByTestId('image-zoom-value')).toHaveText('140 %');
    // keys within a second form one undo step — pause so that 0 is its own
    await page.waitForTimeout(1100);
    await page.keyboard.press('0');
    await expect(toolbar.getByTestId('image-zoom-value')).toHaveText('100 %');
    await page.keyboard.press('Control+z');
    await expect(toolbar.getByTestId('image-zoom-value')).toHaveText('140 %');
  });

  test('Mehrere Bilder mit Shift-Klick wählen und gemeinsam bearbeiten', async ({ page }) => {
    const { slots } = await pageWithTwoImages(page, tmpDir);
    const toolbar = page.getByTestId('image-toolbar');
    await slots.nth(0).click();
    const height = (await page.locator('.text-toolbar-slot').boundingBox())!.height;
    await slots.nth(1).click({ modifiers: ['Shift'] });
    await expect(page.getByTestId('image-toolbar-count')).toHaveText('2 Bilder');
    await expect(slots.nth(1)).toHaveClass(/slot-multi/);
    // the toolbar keeps its height (no shifting page)
    expect((await page.locator('.text-toolbar-slot').boundingBox())!.height).toBe(height);
    await expect(toolbar.getByTestId('image-zoom')).toBeDisabled();

    await toolbar.getByTestId('image-filter').selectOption('grayscale');
    await toolbar.getByTestId('image-rotate-right').click();
    for (const i of [0, 1]) {
      const img = slots.nth(i).getByTestId('slot-image');
      await expect(img.locator('..')).toHaveAttribute('style', /filter: grayscale\(1\)/);
      await expect(img).toHaveAttribute('style', /rotate\(90deg\)/);
    }

    // one undo step per action for both images
    await page.keyboard.press('Control+z');
    for (const i of [0, 1]) await expect(slots.nth(i).getByTestId('slot-image')).not.toHaveAttribute('style', /rotate/);
    await expect(slots.nth(1).getByTestId('slot-image').locator('..')).toHaveAttribute('style', /grayscale/);

    // plain click: single selection again
    await slots.nth(1).click();
    await expect(page.getByTestId('image-toolbar-count')).toHaveCount(0);
    await expect(slots.nth(0)).not.toHaveClass(/slot-multi|slot-active/);
  });

  test('Vorlagen-Editor: mehrere Plätze wählen, ausrichten, verteilen, gleich groß', async ({ page }) => {
    await goToEditStep(page, tmpDir, 1);
    await page.getByRole('button', { name: '← Template ändern' }).click();
    await page.getByRole('button', { name: '+ Eigene Seitenvorlage' }).click();
    await expect(page.getByRole('heading', { name: 'Template-Editor' })).toBeVisible();

    const canvas = page.locator('.konvajs-content canvas').first();
    const box = (await canvas.boundingBox())!;
    // canvas 560 × 420 px = 100 × 100 %
    const at = (xPct: number, yPct: number) => ({ x: box.x + (xPct / 100) * box.width, y: box.y + (yPct / 100) * box.height });
    const draw = async (x1: number, y1: number, x2: number, y2: number) => {
      const a = at(x1, y1);
      const b = at(x2, y2);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 3 });
      await page.mouse.move(b.x, b.y, { steps: 3 });
      await page.mouse.up();
    };
    await draw(5, 10, 25, 30); // 5/10, 20 × 20
    await draw(35, 20, 50, 50); // 35/20, 15 × 30
    await draw(70, 40, 90, 60); // 70/40, 20 × 20
    await expect(page.getByText('3 Slots')).toBeVisible();

    const slotsJson = async () => {
      await page.getByRole('button', { name: 'Als JSON exportieren' }).click();
      const json = JSON.parse((await page.locator('pre').textContent())!);
      await page.getByRole('button', { name: 'Schließen' }).click();
      return json.slots as { x: number; y: number; width: number; height: number }[];
    };

    // Ctrl+A selects all (focus on the editor, not in a text field)
    await canvas.click({ position: { x: 5, y: box.height - 5 } });
    await page.keyboard.press('Control+a');
    const panel = page.getByTestId('template-align-panel');
    await expect(panel).toContainText('3 Plätze');

    await panel.getByTestId('align-top').click();
    expect((await slotsJson()).map((s) => s.y)).toEqual([10, 10, 10]);

    await panel.getByTestId('distribute-horizontal').click();
    // span 5–90, widths 55 → gap 15: 5, 40, 70 (outer slots stay)
    expect((await slotsJson()).map((s) => s.x)).toEqual([5, 40, 70]);

    // same size as the first selected (Ctrl+A: drawing order)
    await panel.getByTestId('match-both').click();
    expect((await slotsJson()).map((s) => [s.width, s.height])).toEqual([[20, 20], [20, 20], [20, 20]]);

    // arrow keys move the selection together (1 %), Shift: one grid step
    // (the closed JSON dialog took the focus with it — click into the editor again)
    await panel.locator('.section-title').first().click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Shift+ArrowRight');
    const moved = await slotsJson();
    expect(moved.map((s) => [s.x, s.y])).toEqual([[10, 11], [45, 11], [75, 11]]);

    // Shift-drag on the background: rubber band selection
    await panel.locator('.section-title').first().click();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    const a = at(1, 1);
    const b = at(50, 50);
    await page.keyboard.down('Shift');
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await expect(panel).toContainText('2 Plätze');
    await page.getByRole('button', { name: '2 Ausgewählte löschen' }).click();
    await expect(page.getByText('1 Slot', { exact: true })).toBeVisible();
  });

  test('Vorlagen-Editor: Hilfslinien, Rückgängig, eigene Vorlage speichern und auf die Seite anwenden', async ({ page }) => {
    await goToEditStep(page, tmpDir, 1);
    await page.locator('[data-page="1"]').click();
    // built-in layout of the page → opened as a copy, back to the page editor afterwards
    await openSidebarTab(page, 'layout');
    await page.getByTestId('edit-page-template').click();
    await expect(page.getByRole('heading', { name: 'Template-Editor' })).toBeVisible();
    await expect(page.getByTestId('template-format')).toContainText('(Projekt)');
    await expect(page.locator('input[type="text"]').first()).toHaveValue(/\(Kopie\)$/);

    // start from scratch on the same page (canvas in the project's proportions)
    await page.getByRole('button', { name: 'Alle löschen' }).click();
    const canvas = page.locator('.konvajs-content canvas').first();
    const box = (await canvas.boundingBox())!;
    const at = (xPct: number, yPct: number) => ({ x: box.x + (xPct / 100) * box.width, y: box.y + (yPct / 100) * box.height });
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 3 });
      await page.mouse.move(to.x, to.y, { steps: 3 });
      await page.mouse.up();
    };
    await drag(at(10, 10), at(30, 40)); // 10/10, 20 × 30
    await drag(at(50, 50), at(70, 70)); // 50/50, 20 × 20
    await expect(page.getByText('2 Slots')).toBeVisible();

    const slotsJson = async () => {
      await page.getByRole('button', { name: 'Als JSON exportieren' }).click();
      const json = JSON.parse((await page.locator('pre').textContent())!);
      await page.getByRole('button', { name: 'Schließen' }).click();
      return json.slots as { x: number; y: number; width: number; height: number }[];
    };

    // without the grid: drag the second slot so its left edge lands 0.6 % right of the
    // first slot's right edge (30 %) → it snaps onto it, the top keeps its free position
    await page.getByLabel('Am Raster einrasten').uncheck();
    await drag(at(60, 60), at(60 - 19.4, 60 - 7.3));
    let slots = await slotsJson();
    expect(slots[1]!.x).toBeCloseTo(30, 1);
    expect(slots[1]!.y).toBeCloseTo(42.7, 0);

    // undo / redo (buttons and keys)
    await page.getByTestId('template-undo').click();
    expect((await slotsJson())[1]!.x).toBeCloseTo(50, 1);
    await page.getByTestId('template-redo').click();
    expect((await slotsJson())[1]!.x).toBeCloseTo(30, 1);
    await page.locator('.section-title').first().click();
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await expect(page.getByText('1 Slot', { exact: true })).toBeVisible();
    await page.keyboard.press('Control+Shift+z');
    await expect(page.getByText('2 Slots')).toBeVisible();

    // save into the library and apply to the page
    await page.locator('input[type="text"]').first().fill('Meine Doppelseite');
    await expect(page.getByTestId('template-dirty')).toBeVisible();
    await page.getByTestId('template-save-apply').click();
    await expect(page.getByRole('heading', { name: 'Template-Editor' })).toHaveCount(0);
    const own = page.locator('.sidebar-right [data-testid="own-template-card"]');
    await expect(own).toHaveCount(1);
    await expect(own).toHaveClass(/selected/);
    await expect(page.getByTestId('page-preview').locator('.slot-container')).toHaveCount(2);

    // edit it again: the library lists it, saving updates the page
    await openSidebarTab(page, 'layout');
    await page.getByTestId('edit-page-template').click();
    await expect(page.locator('input[type="text"]').first()).toHaveValue('Meine Doppelseite');
    await expect(page.getByTestId('template-library-item')).toHaveCount(1);
    await page.getByTestId('template-save').click();
    await expect(page.getByRole('status')).toContainText('gespeichert');
    await page.getByRole('button', { name: '← Zurück' }).click();
    await expect(page.getByTestId('page-preview').locator('.slot-container')).toHaveCount(2);
  });
});

