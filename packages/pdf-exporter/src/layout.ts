import {
  computeCoverGeometry,
  computePageGeometry,
  contentBleedEdges,
  masterFor,
  masterImageOpacity,
  masterTexts,
  placeSlot,
  sizeToMm,
  SAFE_MARGIN_MM,
  type BookProject,
  type CoverGeometry,
  type ImageSlotContent,
  type MmRect,
  type Page,
  type PageGeometry,
  type PageTemplate,
  type PreflightIssue,
  type TextSlotContent,
  type TextStyle,
  CRITICAL_DPI,
  imagePrintRect,
  pageBackground,
  IMAGE_FILTERS,
  IMAGE_ROTATIONS,
  type ImageFilter,
  type ImageRotation,
  type PaperStock,
  type SpineModel,
} from '@memoryink/core';
import type { ImagePreparation } from './image-types.js';

// ============================================
// Render model — what ends up on a printed page
// ============================================

export interface RenderImage {
  kind: 'image';
  rect: MmRect;
  src: string;
  objectFit: 'fill' | 'contain';
  rotation?: number;
}

export interface RenderText {
  kind: 'text';
  rect: MmRect;
  text: string;
  style: TextStyle;
  rotation?: number;
  /** Page and slot of the text — set for slot texts, whose overflow is measured when rendering */
  check?: { page: number | 'cover'; slotId: string };
}

export interface RenderRect {
  kind: 'rect';
  rect: MmRect;
  color: string;
}

export type RenderElement = RenderImage | RenderText | RenderRect;

export interface RenderPage {
  geometry: PageGeometry;
  /** Background colour for the whole bleed box */
  background: string;
  elements: RenderElement[];
  cropMarks: boolean;
  /** Additional fold marks (x positions in mm relative to the media box), e.g. spine edges */
  foldMarksX?: number[];
  /** Proof page: only the trim area is shown, with this note in a footer band below it */
  proof?: { left: string; right: string };
}

export interface LayoutContext {
  project: BookProject;
  templates: Map<string, PageTemplate>;
  preparer: ImagePreparation;
  /** Source of an image for the preparer; null = missing (default: local file path) */
  resolveImage?: (project: BookProject, imageId: string) => string | null;
  issues: PreflightIssue[];
  cropMarks: boolean;
  minEffectiveDpi: number;
  /** Margins of page numbers and titles of master pages (default: 5 mm) */
  margins?: { edge: number; gutter: number };
}

type PageRef = number | 'cover';

/** Resolve an image reference to a local file path */
export function resolveImagePath(project: BookProject, imageId: string): string | null {
  const img = project.images.find((i) => i.id === imageId);
  // never a path from the document itself (`imageId`): only images of the project
  const p = img?.metadata.path ?? '';
  if (p.startsWith('file://')) return decodeURI(p.slice('file://'.length));
  if (p.startsWith('/')) return p;
  return null;
}

/**
 * Place all slots of a template into `area` and return render elements.
 */
async function layoutSlots(
  page: Page,
  template: PageTemplate,
  area: MmRect,
  bleed: number,
  outerEdges: { left: boolean; top: boolean; right: boolean; bottom: boolean },
  ctx: LayoutContext,
  pageRef: PageRef,
): Promise<RenderElement[]> {
  const elements: RenderElement[] = [];

  for (const slot of template.slots) {
    const content = page.content.find((c) => c.slotId === slot.id);
    const placement = placeSlot(slot, area, bleed, outerEdges);

    if (slot.type === 'image') {
      const ic = content?.type === 'image' ? (content as ImageSlotContent) : undefined;
      if (!ic || !ic.imageId) {
        ctx.issues.push({
          severity: 'warning',
          code: 'SLOT_EMPTY',
          message: `${pageLabel(pageRef)}: Bildplatz „${slot.id}“ ist leer und bleibt weiß.`,
          page: pageRef,
          slotId: slot.id,
        });
        continue;
      }

      const sourcePath = (ctx.resolveImage ?? resolveImagePath)(ctx.project, ic.imageId);
      if (!sourcePath) {
        ctx.issues.push({
          severity: 'error',
          code: 'IMAGE_MISSING',
          message: `${pageLabel(pageRef)}: Bilddatei für „${slot.id}“ wurde nicht gefunden.`,
          page: pageRef,
          slotId: slot.id,
          imageId: ic.imageId,
        });
        continue;
      }

      const fit = ic.fit ?? slot.imageFit ?? 'cover';
      const printRect = imagePrintRect(placement, fit);
      try {
        const prepared = await ctx.preparer.prepare({
          sourcePath,
          designRect: placement.designRect,
          printRect,
          fit,
          zoom: ic.zoom,
          panX: ic.panX,
          panY: ic.panY,
          cropX: ic.cropX,
          cropY: ic.cropY,
          rotation: IMAGE_ROTATIONS.includes(ic.rotation as ImageRotation) ? ic.rotation : undefined,
          flipX: ic.flipX === true,
          filter: IMAGE_FILTERS.includes(ic.filter as ImageFilter) ? ic.filter : undefined,
        });

        const dpi = Math.round(prepared.effectiveDpi);
        if (dpi < ctx.minEffectiveDpi) {
          ctx.issues.push({
            severity: dpi < CRITICAL_DPI ? 'error' : 'warning',
            code: 'IMAGE_LOW_DPI',
            message: `${pageLabel(pageRef)}: Bild in „${slot.id}“ hat nur ${dpi} dpi (empfohlen: mindestens ${ctx.minEffectiveDpi} dpi) und kann unscharf gedruckt werden.`,
            page: pageRef,
            slotId: slot.id,
            imageId: ic.imageId,
            dpi,
          });
        }

        elements.push({
          kind: 'image',
          rect: printRect,
          src: prepared.path,
          objectFit: prepared.objectFit,
          rotation: slot.rotation,
        });
      } catch (err) {
        ctx.issues.push({
          severity: 'error',
          code: 'IMAGE_UNREADABLE',
          message: `${pageLabel(pageRef)}: Bild in „${slot.id}“ konnte nicht gelesen werden (${err instanceof Error ? err.message : String(err)}).`,
          page: pageRef,
          slotId: slot.id,
          imageId: ic.imageId,
        });
      }
      continue;
    }

    // Text slot
    const tc = content?.type === 'text' ? (content as TextSlotContent) : undefined;
    const text = tc?.text ?? '';
    if (!text.trim()) continue;

    const style: TextStyle = { ...slot.textStyle, ...tc?.style };
    // margins, font size etc. are checked by preflightProject (core); overflow is measured when rendering
    elements.push({
      kind: 'text',
      rect: placement.designRect,
      text,
      style,
      rotation: slot.rotation,
      check: { page: pageRef, slotId: slot.id },
    });
  }

  return elements;
}

function pageLabel(ref: PageRef): string {
  return ref === 'cover' ? 'Cover' : `Seite ${ref}`;
}

function missingTemplate(ctx: LayoutContext, templateId: string, pageRef: PageRef): void {
  ctx.issues.push({
    severity: 'error',
    code: 'TEMPLATE_MISSING',
    message: `${pageLabel(pageRef)}: Seitenvorlage „${templateId}“ ist dem Export nicht bekannt — die Seite bleibt leer.`,
    page: pageRef,
  });
}

/** Background image, page number and book title of the page's master (below its own content) */
async function layoutMaster(
  page: Page,
  template: PageTemplate,
  color: string,
  area: MmRect,
  bleed: number,
  edges: { left: boolean; top: boolean; right: boolean; bottom: boolean },
  ctx: LayoutContext,
  pageNumber: number,
): Promise<RenderElement[]> {
  const master = masterFor(ctx.project, pageNumber);
  if (!master) return [];
  const elements: RenderElement[] = [];

  if (master.backgroundImageId) {
    const where = `Masterseite „${master.name}“`;
    // once per master, not for every page
    const report = (issue: PreflightIssue) => {
      if (!ctx.issues.some((i) => i.code === issue.code && i.message === issue.message)) ctx.issues.push(issue);
    };
    const imageId = master.backgroundImageId;
    const sourcePath = (ctx.resolveImage ?? resolveImagePath)(ctx.project, imageId);
    const placement = placeSlot({ x: 0, y: 0, width: 100, height: 100, type: 'image' }, area, bleed, edges);
    if (!sourcePath) {
      report({ severity: 'error', code: 'IMAGE_MISSING', message: `${where}: Datei des Hintergrundbilds wurde nicht gefunden.`, imageId });
    } else {
      try {
        const prepared = await ctx.preparer.prepare({
          sourcePath,
          designRect: placement.designRect,
          printRect: placement.printRect,
          fit: 'cover',
          blend: { color, opacity: masterImageOpacity(master) },
        });
        if (Math.round(prepared.effectiveDpi) < ctx.minEffectiveDpi) {
          report({
            severity: 'warning',
            code: 'IMAGE_LOW_DPI',
            message: `${where}: Hintergrundbild hat weniger als ${ctx.minEffectiveDpi} dpi und kann unscharf gedruckt werden.`,
            imageId,
          });
        }
        elements.push({ kind: 'image', rect: placement.printRect, src: prepared.path, objectFit: prepared.objectFit });
      } catch {
        report({ severity: 'error', code: 'IMAGE_UNREADABLE', message: `${where}: Hintergrundbild konnte nicht gelesen werden.`, imageId });
      }
    }
  }

  for (const t of masterTexts({
    project: ctx.project,
    master,
    pageNumber,
    page,
    template,
    widthMm: area.width,
    heightMm: area.height,
    margins: ctx.margins,
  })) {
    elements.push({
      kind: 'text',
      rect: {
        x: area.x + (t.x / 100) * area.width,
        y: area.y + (t.y / 100) * area.height,
        width: (t.width / 100) * area.width,
        height: (t.height / 100) * area.height,
      },
      text: t.text,
      style: t.style,
    });
  }
  return elements;
}

/** Layout one content page */
export async function layoutContentPage(
  page: Page,
  pageNumber: number,
  ctx: LayoutContext,
): Promise<RenderPage> {
  const { width, height } = sizeToMm(ctx.project.size);
  const edges = contentBleedEdges(ctx.project, pageNumber);
  const geometry = computePageGeometry(width, height, ctx.project.bleed, ctx.cropMarks, edges);
  const template = ctx.templates.get(page.templateId);

  if (!template) {
    missingTemplate(ctx, page.templateId, pageNumber);
    return { geometry, background: '#ffffff', elements: [], cropMarks: ctx.cropMarks };
  }

  const master = masterFor(ctx.project, pageNumber);
  const background = pageBackground(page, template, master);
  const elements = [
    ...(await layoutMaster(page, template, background, geometry.trimBox, ctx.project.bleed, edges, ctx, pageNumber)),
    ...(await layoutSlots(page, template, geometry.trimBox, ctx.project.bleed, edges, ctx, pageNumber)),
  ];

  return {
    geometry,
    background,
    elements,
    cropMarks: ctx.cropMarks,
  };
}

/**
 * Layout a spread (layflat): left and right book page on one PDF page.
 * Trim = 2 × page width; bleed only on the outer edges, never at the fold.
 * An empty side (page 1 on the left, an even last page on the right) stays blank.
 */
export async function layoutSpread(
  left: { page: Page; pageNumber: number } | null,
  right: { page: Page; pageNumber: number } | null,
  ctx: LayoutContext,
): Promise<RenderPage> {
  const { width, height } = sizeToMm(ctx.project.size);
  const geometry = computePageGeometry(2 * width, height, ctx.project.bleed, ctx.cropMarks);
  const elements: RenderElement[] = [];
  const bleed = ctx.project.bleed;
  const sides = [
    { side: left, area: { ...geometry.trimBox, width }, edges: { left: true, top: true, right: false, bottom: true } },
    {
      side: right,
      area: { ...geometry.trimBox, x: geometry.trimBox.x + width, width },
      edges: { left: false, top: true, right: true, bottom: true },
    },
  ];

  for (const [i, { side, area, edges }] of sides.entries()) {
    if (!side) continue;
    const template = ctx.templates.get(side.page.templateId);
    if (!template) {
      missingTemplate(ctx, side.page.templateId, side.pageNumber);
      continue;
    }
    const color = pageBackground(side.page, template, masterFor(ctx.project, side.pageNumber));
    if (color.toLowerCase() !== '#ffffff') {
      // page colour incl. its outer bleed, up to the fold
      const x = i === 0 ? geometry.bleedBox.x : area.x;
      elements.push({
        kind: 'rect',
        rect: { x, y: geometry.bleedBox.y, width: area.width + bleed, height: geometry.bleedBox.height },
        color,
      });
    }
    elements.push(...(await layoutMaster(side.page, template, color, area, bleed, edges, ctx, side.pageNumber)));
    elements.push(...(await layoutSlots(side.page, template, area, bleed, edges, ctx, side.pageNumber)));
  }

  const fold = geometry.trimBox.x + width;
  return { geometry, background: '#ffffff', elements, cropMarks: ctx.cropMarks, foldMarksX: [fold] };
}

export interface CoverOptions {
  paperStock?: PaperStock;
  coverType?: 'softcover' | 'hardcover';
  spineWidthMm?: number;
  coverWrapMm?: number;
  spineModel?: SpineModel;
  panelExtraMm?: number;
  spineText?: string;
}

/** Minimum spine width (mm) for printing spine text */
export const MIN_SPINE_FOR_TEXT_MM = 6;

/**
 * Layout the cover as a single spread: back | spine | front.
 * The cover page template is placed on the front panel — or, with `project.coverSpread`, on
 * the whole cover (one surface, the back cover page is not used).
 */
export async function layoutCover(
  ctx: LayoutContext,
  opts: CoverOptions,
): Promise<{ page: RenderPage; geometry: CoverGeometry }> {
  const { width, height } = sizeToMm(ctx.project.size);
  const geometry = computeCoverGeometry({
    pageWidth: width,
    pageHeight: height,
    bleed: ctx.project.bleed,
    contentPageCount: ctx.project.pages.length,
    paperStock: opts.paperStock,
    coverType: opts.coverType,
    spineWidthMm: opts.spineWidthMm,
    coverWrapMm: opts.coverWrapMm,
    spineModel: opts.spineModel,
    panelExtraMm: opts.panelExtraMm,
    withCropMarks: ctx.cropMarks,
  });

  const cover = ctx.project.cover;
  const template = ctx.templates.get(cover.templateId);
  const elements: RenderElement[] = [];
  const background = pageBackground(cover, template);

  const spread = ctx.project.coverSpread === true;
  if (!template) {
    missingTemplate(ctx, cover.templateId, 'cover');
  } else if (spread) {
    // one surface over back panel, spine and front panel, bleeding on all outer edges
    elements.push(
      ...(await layoutSlots(cover, template, geometry.trimBox, geometry.wrap, { left: true, top: true, right: true, bottom: true }, ctx, 'cover')),
    );
  } else {
    elements.push(
      ...(await layoutSlots(
        cover,
        template,
        geometry.frontPanel,
        geometry.wrap,
        // the spine side of the front panel must not bleed onto the spine
        { left: false, top: true, right: true, bottom: true },
        ctx,
        'cover',
      )),
    );
  }

  // Back cover on the left panel — its spine side must not bleed onto the spine
  const back = spread ? undefined : ctx.project.backCover;
  if (back) {
    const backTemplate = ctx.templates.get(back.templateId);
    if (!backTemplate) {
      missingTemplate(ctx, back.templateId, 'cover');
    } else {
      elements.unshift(
        ...(await layoutSlots(
          back,
          backTemplate,
          geometry.backPanel,
          geometry.wrap,
          { left: true, top: true, right: false, bottom: true },
          ctx,
          'cover',
        )),
      );
      const backColor = pageBackground(back, backTemplate);
      if (backColor !== background) {
        // back panel colour incl. its bleed/wrap
        elements.unshift({
          kind: 'rect',
          rect: {
            x: geometry.bleedBox.x,
            y: geometry.bleedBox.y,
            width: geometry.backPanel.x + geometry.backPanel.width - geometry.bleedBox.x,
            height: geometry.bleedBox.height,
          },
          color: backColor,
        });
      }
    }
  }

  // Spine text
  const spineText = (opts.spineText ?? ctx.project.name).trim();
  if (spineText) {
    if (geometry.spineWidth >= MIN_SPINE_FOR_TEXT_MM) {
      const fontSizePt = Math.min(14, (geometry.spineWidth * 0.5) / 0.3528);
      elements.push({
        kind: 'text',
        // the text box is laid out horizontally and rotated 90° around its centre
        rect: {
          x: geometry.spine.x + geometry.spine.width / 2 - (geometry.spine.height - 2 * SAFE_MARGIN_MM * 2) / 2,
          y: geometry.spine.y + geometry.spine.height / 2 - geometry.spine.width / 2,
          width: geometry.spine.height - 2 * SAFE_MARGIN_MM * 2,
          height: geometry.spine.width,
        },
        text: spineText,
        style: {
          fontSize: fontSizePt,
          align: 'center',
          verticalAlign: 'middle',
          color: template?.slots.find((s) => s.type === 'text')?.textStyle?.color ?? '#000000',
          lineHeight: 1,
        },
        rotation: 90,
      });
    } else {
      ctx.issues.push({
        severity: 'info',
        code: 'SPINE_TEXT_SKIPPED',
        message: `Der Buchrücken ist nur ${geometry.spineWidth} mm breit — Rückentext wird erst ab ${MIN_SPINE_FOR_TEXT_MM} mm gedruckt.`,
        page: 'cover',
      });
    }
  }

  const page: RenderPage = {
    geometry,
    background,
    elements,
    cropMarks: ctx.cropMarks,
    foldMarksX: [geometry.spine.x, geometry.spine.x + geometry.spine.width],
  };
  return { page, geometry };
}
