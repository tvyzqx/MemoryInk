import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// export.ts creates its directories and opens the DB on import — use a temp dir
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-export-'));
process.env.DATA_DIR = dataDir;
process.env.EXPORT_DIR = path.join(dataDir, 'exports');
process.env.TEMP_DIR = path.join(dataDir, 'tmp');

const { sanitizeSettings, exportRoutes, describeExportError } = await import('./export.js');
const { ExportAbortedError, PreflightError } = await import('@memoryink/pdf-exporter');
const { default: Fastify } = await import('fastify');
const { closeDb } = await import('../db/schema.js');

afterAll(() => {
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('sanitizeSettings', () => {
  it('accepts the spread layout and drops unknown values', () => {
    expect(sanitizeSettings({ pageLayout: 'spreads' }).pageLayout).toBe('spreads');
    expect(sanitizeSettings({ pageLayout: 'single' }).pageLayout).toBe('single');
    expect(sanitizeSettings({ pageLayout: 'zigzag' })).not.toHaveProperty('pageLayout');
  });

  it('clamps numbers and whitelists enums', () => {
    const s = sanitizeSettings({ dpi: 5000, quality: 10, format: 'docx', pdfXConformance: 'PDF/X-4:2010', foo: 1 });
    expect(s.dpi).toBe(600);
    expect(s.quality).toBe(50);
    expect(s).not.toHaveProperty('format');
    expect(s.pdfXConformance).toBe('PDF/X-4:2010');
    expect(s).not.toHaveProperty('foo');
  });

  it('accepts margins to the edge and the binding (clamped to 0–50 mm)', () => {
    expect(sanitizeSettings({ safeMarginMm: 6.5, gutterMarginMm: '12' })).toMatchObject({ safeMarginMm: 6.5, gutterMarginMm: 12 });
    expect(sanitizeSettings({ safeMarginMm: -3, gutterMarginMm: 999 })).toMatchObject({ safeMarginMm: 0, gutterMarginMm: 50 });
    expect(sanitizeSettings({ gutterMarginMm: 'breit' })).not.toHaveProperty('gutterMarginMm');
  });

  it('passes the proof flag only as true', () => {
    expect(sanitizeSettings({ proof: true }).proof).toBe(true);
    expect(sanitizeSettings({ proof: 'yes' })).not.toHaveProperty('proof');
  });

  it('handles garbage input', () => {
    expect(sanitizeSettings(null)).toEqual({});
    expect(sanitizeSettings('x')).toEqual({});
  });
});

describe('GET /export/presets', () => {
  it('reports presets and server capabilities', async () => {
    const app = Fastify();
    await app.register(exportRoutes);
    const res = await app.inject({ method: 'GET', url: '/export/presets' });
    await app.close();
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.presets.length).toBeGreaterThan(0);
    const caps = body.capabilities;
    expect(Object.keys(caps).sort()).toEqual(['cmyk', 'fogra39', 'ghostscript', 'pdfx4']);
    // PDF/X-4 is only claimed together with CMYK support
    if (caps.pdfx4) expect(caps.cmyk).toBe(true);
    if (!caps.ghostscript) expect(caps.cmyk).toBe(false);
  });
});

describe('describeExportError (Job-Fehler)', () => {
  it('reports preflight errors with the report (422)', () => {
    const report = { ok: false, issues: [] } as unknown as ConstructorParameters<typeof PreflightError>[0];
    expect(describeExportError(new PreflightError(report))).toMatchObject({ status: 422, error: 'Preflight failed', report });
  });

  it('treats an aborted export as cancelled, not as failure', () => {
    expect(describeExportError(new ExportAbortedError())).toBeNull();
  });

  it('passes other errors on as 500 with their message', () => {
    expect(describeExportError(new Error('Ghostscript fehlt'))).toEqual({ status: 500, error: 'Export failed', message: 'Ghostscript fehlt' });
    expect(describeExportError('kaputt')).toMatchObject({ status: 500, message: 'Unknown error' });
  });
});
