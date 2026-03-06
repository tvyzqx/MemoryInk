import { describe, it, expect, vi } from 'vitest';
import sharp from 'sharp';
import { computeHash, hammingDistance, detectDuplicates } from './duplicates.js';

vi.mock('sharp');

// Build a fake raw buffer of (HASH_SIZE+1) × HASH_SIZE grayscale pixels
// HASH_SIZE = 8, so 9 × 8 = 72 bytes
const HASH_SIZE = 8;
const W = HASH_SIZE + 1;
const H = HASH_SIZE;

function makeBuffer(pixelFn: (row: number, col: number) => number): Buffer {
  const buf = Buffer.alloc(W * H);
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      buf[r * W + c] = pixelFn(r, c);
    }
  }
  return buf;
}

function mockSharpWithBuffer(buf: Buffer) {
  vi.mocked(sharp).mockReturnValue({
    resize: vi.fn().mockReturnThis(),
    grayscale: vi.fn().mockReturnThis(),
    raw: vi.fn().mockReturnThis(),
    toBuffer: vi.fn().mockResolvedValue({ data: buf, info: { width: W, height: H } }),
  } as unknown as ReturnType<typeof sharp>);
}

describe('hammingDistance', () => {
  it('returns 0 for identical hashes', () => {
    expect(hammingDistance('0000000000000000', '0000000000000000')).toBe(0);
  });

  it('returns 64 for completely opposite hashes', () => {
    expect(hammingDistance('ffffffffffffffff', '0000000000000000')).toBe(64);
  });

  it('returns 1 for single-bit difference', () => {
    expect(hammingDistance('0000000000000001', '0000000000000000')).toBe(1);
  });

  it('is symmetric', () => {
    const a = 'abcdef1234567890';
    const b = '0fedcba987654321';
    expect(hammingDistance(a, b)).toBe(hammingDistance(b, a));
  });
});

describe('computeHash', () => {
  it('returns a 16-char hex string', async () => {
    const buf = makeBuffer(() => 128);
    mockSharpWithBuffer(buf);
    const hash = await computeHash('/fake/img.jpg');
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('returns all-zeros for a flat uniform image (no gradients)', async () => {
    // All pixels same value → no left > right, all bits 0
    const buf = makeBuffer(() => 100);
    mockSharpWithBuffer(buf);
    const hash = await computeHash('/fake/flat.jpg');
    expect(hash).toBe('0000000000000000');
  });

  it('returns all-ones for strictly decreasing columns', async () => {
    // Left pixel always brighter than right → all bits set
    const buf = makeBuffer((_r, c) => 255 - c * 25);
    mockSharpWithBuffer(buf);
    const hash = await computeHash('/fake/gradient.jpg');
    expect(hash).toBe('ffffffffffffffff');
  });
});

describe('detectDuplicates', () => {
  it('returns no groups for a single image', async () => {
    const buf = makeBuffer(() => 128);
    mockSharpWithBuffer(buf);
    const groups = await detectDuplicates([{ id: 'a', path: '/a.jpg', width: 1920, height: 1080 }]);
    expect(groups).toHaveLength(0);
  });

  it('groups identical images together', async () => {
    const buf = makeBuffer(() => 128);
    vi.mocked(sharp)
      .mockReturnValueOnce({
        resize: vi.fn().mockReturnThis(), grayscale: vi.fn().mockReturnThis(),
        raw: vi.fn().mockReturnThis(), toBuffer: vi.fn().mockResolvedValue({ data: buf }),
      } as unknown as ReturnType<typeof sharp>)
      .mockReturnValueOnce({
        resize: vi.fn().mockReturnThis(), grayscale: vi.fn().mockReturnThis(),
        raw: vi.fn().mockReturnThis(), toBuffer: vi.fn().mockResolvedValue({ data: buf }),
      } as unknown as ReturnType<typeof sharp>);

    const groups = await detectDuplicates([
      { id: 'a', path: '/a.jpg', width: 1920, height: 1080 },
      { id: 'b', path: '/b.jpg', width: 1920, height: 1080 },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.imageIds).toHaveLength(2);
    expect(groups[0]!.similarity).toBeCloseTo(1, 1);
  });

  it('does not group completely different images', async () => {
    // bufA: pixels decrease left→right → all bits 1 → hash "ffffffffffffffff"
    // bufB: pixels increase left→right → all bits 0 → hash "0000000000000000"
    // Hamming distance = 64, way above default threshold of 8
    const bufA = makeBuffer((_r, c) => 255 - c * 10); // bright left, dark right
    const bufB = makeBuffer((_r, c) => c * 10);        // dark left, bright right
    vi.mocked(sharp)
      .mockReturnValueOnce({
        resize: vi.fn().mockReturnThis(), grayscale: vi.fn().mockReturnThis(),
        raw: vi.fn().mockReturnThis(), toBuffer: vi.fn().mockResolvedValue({ data: bufA }),
      } as unknown as ReturnType<typeof sharp>)
      .mockReturnValueOnce({
        resize: vi.fn().mockReturnThis(), grayscale: vi.fn().mockReturnThis(),
        raw: vi.fn().mockReturnThis(), toBuffer: vi.fn().mockResolvedValue({ data: bufB }),
      } as unknown as ReturnType<typeof sharp>);

    const groups = await detectDuplicates([
      { id: 'a', path: '/a.jpg', width: 800, height: 600 },
      { id: 'b', path: '/b.jpg', width: 800, height: 600 },
    ]);
    expect(groups).toHaveLength(0);
  });

  it('puts highest-resolution image first in group', async () => {
    const buf = makeBuffer(() => 128);
    vi.mocked(sharp)
      .mockReturnValueOnce({
        resize: vi.fn().mockReturnThis(), grayscale: vi.fn().mockReturnThis(),
        raw: vi.fn().mockReturnThis(), toBuffer: vi.fn().mockResolvedValue({ data: buf }),
      } as unknown as ReturnType<typeof sharp>)
      .mockReturnValueOnce({
        resize: vi.fn().mockReturnThis(), grayscale: vi.fn().mockReturnThis(),
        raw: vi.fn().mockReturnThis(), toBuffer: vi.fn().mockResolvedValue({ data: buf }),
      } as unknown as ReturnType<typeof sharp>);

    // 'b' is higher resolution
    const groups = await detectDuplicates([
      { id: 'a', path: '/a.jpg', width: 800, height: 600 },
      { id: 'b', path: '/b.jpg', width: 3840, height: 2160 },
    ]);
    expect(groups[0]!.imageIds[0]).toBe('b');
  });
});
