import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToTemplateStep, isolateTemplateLibrary, openSidebarTab } from './helpers.js';

test.describe('Eigene Vorlagen: Drehung, Textstil, automatisches Layout', () => {
  test.beforeEach(async ({ page }) => {
    await isolateTemplateLibrary(page);
  });

  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-own-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('Platz drehen (Griff und Feld), Textstil voreinstellen, im Layout mitverwenden', async ({ page }) => {
    await goToTemplateStep(page, tmpDir, 4);
    await page.getByRole('button', { name: '+ Eigene Seitenvorlage' }).click();
    await expect(page.getByRole('heading', { name: 'Template-Editor' })).toBeVisible();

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
    const slotsJson = async () => {
      await page.getByRole('button', { name: 'Als JSON exportieren' }).click();
      const json = JSON.parse((await page.locator('pre').textContent())!);
      await page.getByRole('button', { name: 'Schließen' }).click();
      return json.slots as { x: number; y: number; width: number; height: number; rotation?: number; textStyle?: Record<string, unknown> }[];
    };

    await drag(at(5, 5), at(45, 60)); // image 5/5, 40 × 55
    await page.getByRole('button', { name: '📝 Text' }).click();
    await drag(at(50, 70), at(90, 85)); // text 50/70, 40 × 15 — selected afterwards
    await expect(page.getByText('2 Slots')).toBeVisible();

    // rotation handle: 50 px above the top edge; pulling it to the right of the centre → 90°
    const centre = at(70, 77.5);
    const top = at(70, 70);
    await drag({ x: top.x, y: top.y - 50 }, { x: centre.x + 80, y: centre.y + 2 });
    let slots = await slotsJson();
    expect(slots[1]!.rotation).toBe(90);
    expect(slots[1]!.x).toBeCloseTo(50, 1);
    expect(slots[1]!.width).toBeCloseTo(40, 1);

    // number field and quick buttons
    const rotation = page.getByTestId('slot-rotation');
    await rotation.fill('10');
    await expect(rotation).toHaveValue('10');
    slots = await slotsJson();
    expect(slots[1]!.rotation).toBe(10);

    // text style preset
    const style = page.getByTestId('slot-text-style');
    await style.locator('select').nth(1).selectOption('24');
    await style.getByTitle('Fett').click();
    await style.getByTitle('Linksbündig').click();
    slots = await slotsJson();
    expect(slots[1]!.textStyle).toEqual({ fontSize: 24, fontWeight: 'bold', align: 'left' });

    // dragging the rotated slot moves it and keeps the rotation (grid: 5 %)
    await drag(at(70, 77.5), at(60, 72.5));
    slots = await slotsJson();
    expect(slots[1]).toMatchObject({ x: 40, y: 65, rotation: 10 });
    expect(slots[0]).toMatchObject({ x: 5, y: 5, width: 40, height: 55 });

    // undo brings the old position back, the rotation stays
    await page.getByTestId('template-undo').click();
    slots = await slotsJson();
    expect(slots[1]).toMatchObject({ x: 50, y: 70, rotation: 10 });

    await page.locator('input[type="text"]').first().fill('Schräg mit Text');
    await page.getByTestId('template-save').click();
    await expect(page.getByRole('status')).toContainText('gespeichert');
    await page.getByRole('button', { name: '← Zurück' }).click();

    // template step: own templates are on by default, the choice is remembered
    const own = page.getByTestId('own-auto-templates');
    await expect(own).toContainText('Eigene Vorlagen mitverwenden (1 von 1)');
    const checkbox = own.getByRole('checkbox');
    await expect(checkbox).toBeChecked();
    await checkbox.uncheck();
    await expect(own).toContainText('(0 von 1)');
    const excluded = await page.evaluate(() => localStorage.getItem('memoryink:auto-layout-excluded'));
    expect(JSON.parse(excluded!)).toHaveLength(1);
    await checkbox.check();
    await expect(own).toContainText('(1 von 1)');

    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await expect(page.getByTitle(/Rückgängig/i)).toBeVisible({ timeout: 5000 });

    // on a page: rotated slot and the preset text style
    await page.locator('[data-page="1"]').click();
    await openSidebarTab(page, 'layout');
    await page.locator('.sidebar-right [data-testid="own-template-card"]').click();
    const slotsOnPage = page.getByTestId('page-preview').locator('.slot-container');
    await expect(slotsOnPage).toHaveCount(2);
    const textSlot = slotsOnPage.nth(1);
    await expect(textSlot).toHaveAttribute('style', /rotate\(10deg\)/);
    await textSlot.dblclick();
    await expect(page.locator('.text-toolbar-slot').getByTitle('Fett')).toHaveClass(/active/);
    await expect(page.locator('.text-toolbar-slot').getByTitle('Linksbündig')).toHaveClass(/active/);
  });
});
