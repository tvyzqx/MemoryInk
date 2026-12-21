import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import type { BookProject } from '@memoryink/core';

// IndexedDB is not available in node — the local originals come from this stub
const storedBlobs: { id: string; blob: Blob; filename: string; preview?: boolean }[] = [];
vi.mock('../store/local-db.js', () => ({
  getProjectImageBlobs: vi.fn(async () => storedBlobs),
}));

const { exportProject, exportProjectOnServer, waitForExportJob, ExportCancelledError, ExportError } = await import('./export.js');
const { AuthRequiredError } = await import('./client.js');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
function stubFetch(handler: Handler) {
  const mock = vi.fn(async (url: string, init: RequestInit = {}) => handler(url, init));
  vi.stubGlobal('fetch', mock);
  return mock;
}

const result = { success: true, pageCount: 2, report: { ok: true, issues: [] }, downloadUrls: { cover: null, content: '/tmp-exports/x/c.pdf', report: null } };

function project(imageIds: string[]): BookProject {
  return {
    id: 'p1',
    name: 'Test',
    size: { width: 210, height: 297, unit: 'mm' },
    bleed: 3,
    cover: { id: 'c', templateId: 'full-bleed', content: [] },
    pages: [{ id: 'pg', templateId: 'grid', content: imageIds.map((imageId, i) => ({ slotId: `s${i}`, type: 'image', imageId })) }],
    images: imageIds.map((id) => ({ id, metadata: { filename: `${id}.jpg`, path: '', width: 1, height: 1 } })),
  } as unknown as BookProject;
}

beforeEach(() => {
  storedBlobs.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe('exportProject (Upload in Paketen + Job)', () => {
  it('uploads the used images in packages below the limit, starts the job and polls it', async () => {
    for (const id of ['a', 'b', 'c', 'unused']) storedBlobs.push({ id, blob: new Blob(['x'.repeat(40)]), filename: `${id}.jpg` });
    const packages: string[][] = [];
    let polls = 0;
    const mock = stubFetch(async (url, init) => {
      if (url.endsWith('/export-uploads') && init.method === 'POST') return json({ id: 'tmp-1-aaaaaaaaaaaa' }, 201);
      if (url.endsWith('/export-uploads/tmp-1-aaaaaaaaaaaa/images')) {
        const form = init.body as FormData;
        packages.push(form.getAll('images').map((f) => (f as File).name));
        return json({ received: 1, total: 1 });
      }
      if (url.endsWith('/export-uploads/tmp-1-aaaaaaaaaaaa/export-jobs')) {
        const body = JSON.parse(String(init.body));
        expect(body.project.id).toBe('p1');
        expect(body.settings).toEqual({ format: 'pdf' });
        return json({ id: 'job-1', status: 'queued', queuePosition: 2 }, 202);
      }
      if (url.endsWith('/export-jobs/job-1')) {
        polls++;
        if (polls === 1) return json({ id: 'job-1', status: 'running', progress: { step: 'convert', part: 'content' } });
        return json({ id: 'job-1', status: 'done', result });
      }
      throw new Error(`unerwartet: ${init.method} ${url}`);
    });

    const progress: unknown[] = [];
    const exported = await exportProject(project(['a', 'b', 'c']), { format: 'pdf' }, [], (p) => progress.push(p), undefined, 100);

    expect(exported).toEqual(result);
    // 40 + 40 bytes fit in 100, the third image starts a new package; „unused“ is not sent
    expect(packages).toEqual([['a__a.jpg', 'b__b.jpg'], ['c__c.jpg']]);
    expect(progress).toContainEqual({ phase: 'upload', done: 2, total: 3 });
    expect(progress).toContainEqual({ phase: 'queued', position: 2 });
    expect(progress).toContainEqual({ phase: 'render', step: { step: 'convert', part: 'content' } });
    // the upload was not deleted (it became a job)
    expect(mock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  }, 15_000);

  it('removes the upload when the export is cancelled before the job starts', async () => {
    storedBlobs.push({ id: 'a', blob: new Blob(['x']), filename: 'a.jpg' });
    const controller = new AbortController();
    const mock = stubFetch(async (url, init) => {
      if (url.endsWith('/export-uploads') && init.method === 'POST') return json({ id: 'tmp-1-bbbbbbbbbbbb' }, 201);
      if (url.endsWith('/images')) {
        controller.abort();
        throw new DOMException('aborted', 'AbortError');
      }
      return json({}, 204);
    });
    await expect(exportProject(project(['a']), {}, [], undefined, controller.signal)).rejects.toBeInstanceOf(ExportCancelledError);
    expect(mock.mock.calls.some(([url, init]) => init?.method === 'DELETE' && url.endsWith('/export-uploads/tmp-1-bbbbbbbbbbbb'))).toBe(true);
  });

  it('maps 401 to AuthRequiredError and a network failure to „nicht erreichbar“', async () => {
    stubFetch(() => json({ error: 'Not authenticated', authMode: 'token' }, 401));
    await expect(exportProject(project([]), {}, [])).rejects.toBeInstanceOf(AuthRequiredError);

    stubFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    await expect(exportProject(project([]), {}, [])).rejects.toThrow(/nicht erreichbar/);
  });

  it('reports a package the proxy refuses as too large', async () => {
    storedBlobs.push({ id: 'a', blob: new Blob(['x']), filename: 'a.jpg' });
    stubFetch((url, init) => {
      if (url.endsWith('/export-uploads') && init.method === 'POST') return json({ id: 'tmp-1-cccccccccccc' }, 201);
      if (url.endsWith('/images')) return new Response('<html>413</html>', { status: 413 });
      return json({}, 204);
    });
    await expect(exportProject(project(['a']), {}, [])).rejects.toThrow(/zu groß/);
  });
});

describe('exportProjectOnServer', () => {
  it('starts the job for the synced project and returns its result', async () => {
    const mock = stubFetch((url, init) => {
      if (url.endsWith('/projects/p1/export-jobs')) {
        expect(init.method).toBe('POST');
        expect(JSON.parse(String(init.body))).toMatchObject({ format: 'pdf', templates: [] });
        return json({ id: 'job-2', status: 'done', result }, 202);
      }
      throw new Error(`unerwartet: ${url}`);
    });
    expect(await exportProjectOnServer(project([]), { format: 'pdf' }, [])).toEqual(result);
    expect(mock).toHaveBeenCalledTimes(1);
  });
});

describe('waitForExportJob', () => {
  it('turns a failed job into ExportError with the preflight report', async () => {
    const report = { ok: false, issues: [{ severity: 'error', code: 'X', message: 'kaputt' }] };
    const err = await waitForExportJob({
      id: 'job-3',
      status: 'failed',
      error: { status: 422, error: 'Preflight failed', message: 'Preflight hat Fehler gefunden', report: report as never },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExportError);
    expect((err as InstanceType<typeof ExportError>).message).toBe('Preflight hat Fehler gefunden');
    expect((err as InstanceType<typeof ExportError>).report).toEqual(report);
  });

  it('tolerates proxy hiccups while polling', async () => {
    let n = 0;
    stubFetch(() => {
      n++;
      if (n === 1) throw new TypeError('Failed to fetch');
      if (n === 2) return new Response('bad gateway', { status: 502 });
      return json({ id: 'job-4', status: 'done', result });
    });
    expect(await waitForExportJob({ id: 'job-4', status: 'running' }, undefined, undefined, 1)).toEqual(result);
  });

  it('gives up after repeated failures and when the server forgot the job', async () => {
    stubFetch(() => new Response('', { status: 524 }));
    await expect(waitForExportJob({ id: 'job-5', status: 'running' }, undefined, undefined, 1)).rejects.toThrow(/zu lange/);

    stubFetch(() => json({ error: 'Export job not found or expired' }, 404));
    await expect(waitForExportJob({ id: 'job-6', status: 'running' }, undefined, undefined, 1)).rejects.toThrow(/erneut starten/);
  });

  it('cancels the job on the server when the user aborts', async () => {
    const controller = new AbortController();
    const mock = stubFetch((_url, init) => {
      if (init.method === 'DELETE') return json({ id: 'job-7', status: 'cancelled' });
      return json({ id: 'job-7', status: 'running' });
    });
    const pending = waitForExportJob({ id: 'job-7', status: 'running' }, undefined, controller.signal, 20);
    setTimeout(() => controller.abort(), 30);
    await expect(pending).rejects.toBeInstanceOf(ExportCancelledError);
    expect(mock.mock.calls.some(([url, init]) => init?.method === 'DELETE' && url.endsWith('/export-jobs/job-7'))).toBe(true);
  });

  it('reports a job cancelled on the server as cancelled', async () => {
    await expect(waitForExportJob({ id: 'job-8', status: 'cancelled' })).rejects.toBeInstanceOf(ExportCancelledError);
  });
});
