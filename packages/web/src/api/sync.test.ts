import { describe, it, expect, vi, afterEach } from 'vitest';
import { findMissingBlobs, uploadBlob, downloadBlob, BlobRejectedError, MISSING_BATCH } from './sync.js';
import { AuthRequiredError } from './client.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

function stubFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn(async (url: string, init: RequestInit) => handler(url, init));
  vi.stubGlobal('fetch', mock);
  return mock;
}

describe('findMissingBlobs', () => {
  it('deduplicates, batches and sends the CSRF header', async () => {
    const hashes = Array.from({ length: MISSING_BATCH + 5 }, (_, i) => i.toString(16).padStart(64, '0'));
    const mock = stubFetch((_url, init) => {
      const body = JSON.parse(String(init.body)) as { sha256: string[] };
      return json({ missing: body.sha256.slice(0, 1) });
    });
    const missing = await findMissingBlobs([...hashes, hashes[0]!]);
    expect(mock).toHaveBeenCalledTimes(2);
    expect(missing).toEqual([hashes[0], hashes[MISSING_BATCH]]);
    const [url, init] = mock.mock.calls[0]!;
    expect(url).toMatch(/\/sync\/blobs\/missing$/);
    expect(new Headers(init.headers).get('X-MemoryInk-Client')).toBe('web');
    expect(init.credentials).toBe('include');
  });

  it('maps 401 to AuthRequiredError', async () => {
    stubFetch(() => json({ error: 'Not authenticated' }, 401));
    await expect(findMissingBlobs(['a'.repeat(64)])).rejects.toBeInstanceOf(AuthRequiredError);
  });
});

describe('uploadBlob', () => {
  const hash = 'b'.repeat(64);

  it('PUTs the raw blob with its type and reports whether it was new', async () => {
    const mock = stubFetch(() => json({ sha256: hash, size: 3, mimeType: 'image/png', width: 1, height: 1 }, 201));
    const result = await uploadBlob(hash, new Blob(['abc'], { type: 'image/png' }));
    expect(result).toMatchObject({ created: true, width: 1 });
    const [url, init] = mock.mock.calls[0]!;
    expect(url).toMatch(new RegExp(`/sync/blobs/${hash}$`));
    expect(init.method).toBe('PUT');
    expect(new Headers(init.headers).get('Content-Type')).toBe('image/png');

    stubFetch(() => json({ sha256: hash, size: 3, mimeType: 'image/png', width: 1, height: 1 }, 200));
    expect((await uploadBlob(hash, new Blob(['abc'], { type: 'image/png' }))).created).toBe(false);
  });

  it('marks permanent rejections (no retry) and keeps other errors retryable', async () => {
    stubFetch(() => json({ message: 'Hash stimmt nicht' }, 422));
    const err = await uploadBlob(hash, new Blob(['x'])).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BlobRejectedError);
    expect((err as BlobRejectedError).status).toBe(422);
    expect((err as Error).message).toBe('Hash stimmt nicht');

    stubFetch(() => json({ error: 'busy' }, 503));
    const transient = await uploadBlob(hash, new Blob(['x'])).catch((e: unknown) => e);
    expect(transient).not.toBeInstanceOf(BlobRejectedError);
    expect(transient).toBeInstanceOf(Error);
  });
});

describe('downloadBlob', () => {
  it('returns the blob or null for unknown hashes', async () => {
    stubFetch(() => new Response(new Blob(['img']), { status: 200, headers: { 'content-type': 'image/jpeg' } }));
    expect(await (await downloadBlob('c'.repeat(64)))!.text()).toBe('img');
    stubFetch(() => json({ error: 'Not found' }, 404));
    expect(await downloadBlob('c'.repeat(64))).toBeNull();
  });
});
