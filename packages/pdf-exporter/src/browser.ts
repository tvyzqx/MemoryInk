// Entry point for the browser (`@memoryink/pdf-exporter/browser`): no Node APIs, no sharp,
// no puppeteer. The caller provides fonts, images and the platform (export-core.ts).

export * from './export-core.js';
export * from './ghostscript-args.js';
export type { ImagePreparation, PrepareImageInput, PreparedImage } from './image-types.js';
export { cropInSource, hexToRgb, jpegQualityFor, planImage, prepareKey } from './image-plan.js';
export type { ImagePlan, PixelBox } from './image-plan.js';
export type { RenderPage, RenderElement } from './layout.js';
export { renderPagesWithPdfkit } from './pdfkit-render.js';
export type { ImageSource, PdfkitRenderOptions, PdfkitRenderResult, MissingGlyphs } from './pdfkit-render.js';
export type { FontSource } from './font-faces.js';
