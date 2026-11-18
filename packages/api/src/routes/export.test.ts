import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// export.ts creates its directories and opens the DB on import — use a temp dir
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-export-'));
process.env.DATA_DIR = dataDir;
process.env.EXPORT_DIR = path.join(dataDir, 'exports');
process.env.TEMP_DIR = path.join(dataDir, 'tmp');

const { sanitizeSettings } = await import('./export.js');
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

  it('handles garbage input', () => {
    expect(sanitizeSettings(null)).toEqual({});
    expect(sanitizeSettings('x')).toEqual({});
  });
});
