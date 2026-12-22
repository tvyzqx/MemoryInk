import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { psTextString } from './ghostscript-args.js';

const SRC = path.dirname(fileURLToPath(import.meta.url));

/** All source files reachable from `entry` and the packages they import */
async function collect(entry: string): Promise<{ files: Map<string, string>; packages: Set<string> }> {
  const files = new Map<string, string>();
  const packages = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const name = queue.pop()!;
    if (files.has(name)) continue;
    const text = await fs.readFile(path.join(SRC, name), 'utf-8');
    files.set(name, text);
    for (const m of text.matchAll(/^(?:import|export)\b[^;]*?from '([^']+)';/gms)) {
      if (m[1]!.startsWith('./')) queue.push(m[1]!.slice(2).replace(/\.js$/, '.ts'));
      else packages.add(m[1]!);
    }
  }
  return { files, packages };
}

describe('browser entry', () => {
  it('needs no Node APIs', async () => {
    const { files, packages } = await collect('browser.ts');
    expect([...files.keys()]).toContain('export-core.ts');
    expect([...packages].sort()).toEqual(['@memoryink/core', 'pdf-lib', 'pdfkit']);
    for (const [name, text] of files) {
      expect(text, name).not.toMatch(/\bBuffer\.|\bprocess\.|\brequire\(|import\(/);
    }
  });

  it('writes PDF text strings as UTF-16BE with BOM', () => {
    expect(psTextString('Aß–😀')).toBe('<FEFF004100DF2013D83DDE00>');
  });
});
