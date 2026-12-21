import { pathToFileURL } from 'node:url';
import { CROP_MARK_LENGTH_MM, DEFAULT_FONT_FAMILY, type MmRect, type TextStyle } from '@memoryink/core';
import type { RenderElement, RenderPage } from './layout.js';

// ============================================
// HTML generation (pure) — rendered to PDF by Chromium
// ============================================

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Only allow simple CSS colour values — anything else falls back */
export function safeColor(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  const v = value.trim();
  if (/^#[0-9a-f]{3,8}$/i.test(v)) return v;
  if (/^(rgb|rgba|hsl|hsla)\([\d\s.,%]+\)$/i.test(v)) return v;
  if (/^[a-z]{3,20}$/i.test(v)) return v;
  return fallback;
}

/** Quote a font family list safely */
export function safeFontFamily(value: string | undefined): string {
  const families = (value ?? '')
    .split(',')
    .map((f) => f.trim().replace(/^['"]|['"]$/g, ''))
    .filter((f) => /^[\w\s-]{1,60}$/.test(f))
    // single quotes: the value ends up inside a double-quoted style attribute
    .map((f) => (['serif', 'sans-serif', 'monospace', 'cursive'].includes(f) ? f : `'${f}'`));
  if (families.length === 0) families.push(`'${DEFAULT_FONT_FAMILY}'`);
  families.push('sans-serif');
  return [...new Set(families)].join(', ');
}

const n = (v: number) => Math.round(v * 1000) / 1000;

function rectStyle(r: MmRect, rotation?: number): string {
  return [
    'position:absolute',
    `left:${n(r.x)}mm`,
    `top:${n(r.y)}mm`,
    `width:${n(r.width)}mm`,
    `height:${n(r.height)}mm`,
    rotation ? `transform:rotate(${n(rotation)}deg);transform-origin:center center` : '',
  ]
    .filter(Boolean)
    .join(';');
}

function textCss(style: TextStyle): string {
  // Default: vertically centred — same as the editor
  const valign =
    style.verticalAlign === 'bottom' ? 'flex-end' : style.verticalAlign === 'top' ? 'flex-start' : 'center';
  const align = style.align === 'left' || style.align === 'right' ? style.align : 'center';
  const justify = align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start';
  return [
    `font-family:${safeFontFamily(style.fontFamily)}`,
    `font-size:${n(Number(style.fontSize) > 0 ? Number(style.fontSize) : 12)}pt`,
    `font-weight:${style.fontWeight === 'bold' ? 'bold' : 'normal'}`,
    `font-style:${style.fontStyle === 'italic' ? 'italic' : 'normal'}`,
    `color:${safeColor(style.color, '#000000')}`,
    `text-align:${align}`,
    `line-height:${n(Number(style.lineHeight) > 0 ? Number(style.lineHeight) : 1.4)}`,
    'display:flex',
    `align-items:${valign}`,
    `justify-content:${justify}`,
    'white-space:pre-wrap',
    'overflow-wrap:break-word',
    'overflow:hidden',
  ].join(';');
}

export function renderElement(el: RenderElement): string {
  switch (el.kind) {
    case 'rect':
      return `<div style="${rectStyle(el.rect)};background:${safeColor(el.color, '#ffffff')}"></div>`;
    case 'image':
      return `<div style="${rectStyle(el.rect, el.rotation)};overflow:hidden"><img src="${escapeHtml(
        pathToFileURL(el.src).href,
      )}" style="width:100%;height:100%;object-fit:${el.objectFit};display:block" alt=""></div>`;
    case 'text': {
      // slot texts carry their page/slot so that an overflow can be reported after layout
      const check = el.check ? ` data-page="${escapeHtml(String(el.check.page))}" data-slot="${escapeHtml(el.check.slotId)}"` : '';
      return `<div${check} style="${rectStyle(el.rect, el.rotation)};${textCss(el.style)}"><span style="width:100%">${escapeHtml(
        el.text,
      )}</span></div>`;
    }
  }
}

/** Crop marks in the slug area, starting outside the bleed so they never print into the page */
export function renderCropMarks(page: RenderPage): string {
  const g = page.geometry;
  if (!page.cropMarks || g.slug <= 0) return '';

  const t = g.trimBox;
  const gap = g.bleed + 1; // start 1 mm outside the bleed edge
  const len = Math.min(CROP_MARK_LENGTH_MM, g.slug - 1);
  const lines: string[] = [];
  const line = (x1: number, y1: number, x2: number, y2: number) =>
    lines.push(`<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}"/>`);

  const left = t.x;
  const right = t.x + t.width;
  const top = t.y;
  const bottom = t.y + t.height;

  for (const x of [left, right]) {
    line(x, top - gap, x, top - gap - len);
    line(x, bottom + gap, x, bottom + gap + len);
  }
  for (const y of [top, bottom]) {
    // no bleed at the binding: the marks start right outside the trim edge there
    const gapLeft = t.x - g.bleedBox.x + 1;
    const gapRight = g.bleedBox.x + g.bleedBox.width - right + 1;
    line(left - gapLeft, y, left - gapLeft - len, y);
    line(right + gapRight, y, right + gapRight + len, y);
  }
  // Fold marks (spine edges on the cover)
  for (const x of page.foldMarksX ?? []) {
    line(x, top - gap, x, top - gap - len);
    line(x, bottom + gap, x, bottom + gap + len);
  }

  return `<svg style="position:absolute;left:0;top:0;width:${n(g.mediaWidth)}mm;height:${n(
    g.mediaHeight,
  )}mm" viewBox="0 0 ${n(g.mediaWidth)} ${n(g.mediaHeight)}" xmlns="http://www.w3.org/2000/svg"><g stroke="#000" stroke-width="0.1" fill="none">${lines.join(
    '',
  )}</g></svg>`;
}

/** Height of the footer band below a proof page (mm) */
export const PROOF_FOOTER_MM = 8;

/** Size of the PDF page for a render page: the media box, or trim + footer for a proof */
export function pageSize(page: RenderPage): { width: number; height: number } {
  const g = page.geometry;
  return page.proof
    ? { width: g.trimBox.width, height: g.trimBox.height + PROOF_FOOTER_MM }
    : { width: g.mediaWidth, height: g.mediaHeight };
}

export function renderPage(page: RenderPage): string {
  const g = page.geometry;
  const bg = `<div style="${rectStyle(g.bleedBox)};background:${safeColor(page.background, '#ffffff')}"></div>`;
  const body = page.elements.map(renderElement).join('');
  if (page.proof) {
    // Trim area only (what the bound book shows), the note in a band below — never over the page
    const t = g.trimBox;
    const size = pageSize(page);
    return `<section class="page" style="width:${n(size.width)}mm;height:${n(size.height)}mm"><div style="position:absolute;left:0;top:0;width:${n(
      t.width,
    )}mm;height:${n(t.height)}mm;overflow:hidden"><div style="position:absolute;left:${n(-t.x)}mm;top:${n(-t.y)}mm;width:${n(
      g.mediaWidth,
    )}mm;height:${n(g.mediaHeight)}mm">${bg}${body}</div></div><div class="proof-footer" style="position:absolute;left:0;top:${n(
      t.height,
    )}mm;width:${n(t.width)}mm;height:${PROOF_FOOTER_MM}mm"><span>${escapeHtml(page.proof.left)}</span><span>${escapeHtml(
      page.proof.right,
    )}</span></div></section>`;
  }
  return `<section class="page" style="width:${n(g.mediaWidth)}mm;height:${n(g.mediaHeight)}mm">${bg}${body}${renderCropMarks(
    page,
  )}</section>`;
}

/**
 * Build one HTML document. All pages in a document must share the same media size.
 */
export function renderDocument(pages: RenderPage[], title = 'MemoryInk', fontCss = ''): string {
  const first = pages[0];
  if (!first) throw new Error('renderDocument: no pages');
  const { width: mediaWidth, height: mediaHeight } = pageSize(first);

  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
${fontCss}
@page { size: ${n(mediaWidth)}mm ${n(mediaHeight)}mm; margin: 0; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { margin: 0; padding: 0; background: #ffffff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.page { position: relative; overflow: hidden; break-after: page; page-break-after: always; }
.page:last-child { break-after: auto; page-break-after: auto; }
.proof-footer { display: flex; align-items: center; justify-content: space-between; gap: 4mm; padding: 0 1mm; border-top: 0.2mm solid #bbbbbb; font: 7pt 'Open Sans', sans-serif; color: #666666; white-space: nowrap; overflow: hidden; }
</style>
</head>
<body>
${pages.map(renderPage).join('\n')}
</body>
</html>`;
}
