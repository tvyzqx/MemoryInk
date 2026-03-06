import sharp from 'sharp';
import type { ProjectImage, DuplicateGroup } from '@memoryink/core';
export type { DuplicateGroup };

// ============================================
// Perceptual Hash (dHash) Duplicate Detection
// ============================================

// Hash size: 8×8 gradient comparisons → 64-bit hash
const HASH_SIZE = 8;

/**
 * Compute a difference hash (dHash) for an image.
 * Resize to (HASH_SIZE+1) × HASH_SIZE, convert to grayscale,
 * then store 1 if each pixel is brighter than the one to its right.
 * Returns a 64-character hex string.
 */
export async function computeHash(filePath: string): Promise<string> {
  const { data } = await sharp(filePath)
    .resize(HASH_SIZE + 1, HASH_SIZE, { fit: 'fill' })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  let bits = 0n;
  let bit = 63n;

  for (let row = 0; row < HASH_SIZE; row++) {
    for (let col = 0; col < HASH_SIZE; col++) {
      const idx = row * (HASH_SIZE + 1) + col;
      const left = data[idx] ?? 0;
      const right = data[idx + 1] ?? 0;
      if (left > right) {
        bits |= 1n << bit;
      }
      bit--;
    }
  }

  return bits.toString(16).padStart(16, '0');
}

/**
 * Count differing bits between two hex hash strings (Hamming distance).
 */
export function hammingDistance(hashA: string, hashB: string): number {
  const a = BigInt(`0x${hashA}`);
  const b = BigInt(`0x${hashB}`);
  let xor = a ^ b;
  let count = 0;
  while (xor > 0n) {
    count += Number(xor & 1n);
    xor >>= 1n;
  }
  return count;
}

export interface DuplicateDetectionOptions {
  /** Maximum Hamming distance to consider images as duplicates (default: 8) */
  threshold?: number;
}

/**
 * Detect duplicate images using perceptual hashing.
 * Returns groups of images that are near-identical.
 * Images not in any group are considered unique.
 */
export async function detectDuplicates(
  images: Array<{ id: string; path: string; width: number; height: number }>,
  options: DuplicateDetectionOptions = {}
): Promise<DuplicateGroup[]> {
  const threshold = options.threshold ?? 8;

  // Compute hashes for all images
  const hashes: Array<{ id: string; hash: string; width: number; height: number }> = [];
  for (const img of images) {
    try {
      const hash = await computeHash(img.path);
      hashes.push({ id: img.id, hash, width: img.width, height: img.height });
    } catch {
      // Skip unreadable images
    }
  }

  // Union-Find for grouping
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    if (parent.get(id) === undefined) parent.set(id, id);
    const p = parent.get(id)!;
    if (p !== id) {
      const root = find(p);
      parent.set(id, root);
      return root;
    }
    return id;
  };
  const union = (a: string, b: string) => {
    parent.set(find(a), find(b));
  };

  const pairSimilarities = new Map<string, number>();

  // Compare all pairs
  for (let i = 0; i < hashes.length; i++) {
    for (let j = i + 1; j < hashes.length; j++) {
      const a = hashes[i]!;
      const b = hashes[j]!;
      const dist = hammingDistance(a.hash, b.hash);
      if (dist <= threshold) {
        union(a.id, b.id);
        const key = [a.id, b.id].sort().join(':');
        pairSimilarities.set(key, 1 - dist / 64);
      }
    }
  }

  // Collect groups
  const groups = new Map<string, string[]>();
  for (const h of hashes) {
    const root = find(h.id);
    const g = groups.get(root) ?? [];
    g.push(h.id);
    groups.set(root, g);
  }

  const result: DuplicateGroup[] = [];
  for (const [, ids] of groups) {
    if (ids.length < 2) continue;

    // Pick the highest-resolution image as representative
    const sorted = [...ids].sort((a, b) => {
      const ha = hashes.find((h) => h.id === a)!;
      const hb = hashes.find((h) => h.id === b)!;
      return hb.width * hb.height - ha.width * ha.height;
    });

    // Average similarity across all pairs in the group
    let simSum = 0;
    let simCount = 0;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const key = [ids[i]!, ids[j]!].sort().join(':');
        simSum += pairSimilarities.get(key) ?? 0;
        simCount++;
      }
    }
    const similarity = simCount > 0 ? simSum / simCount : 1;

    result.push({
      keepIndex: 0,
      imageIds: sorted,
      similarity: Math.round(similarity * 100) / 100,
    });
  }

  return result;
}

/**
 * Convenience: find duplicates from ProjectImage array.
 * Returns groups sorted by group size (largest first).
 */
export async function findDuplicatesInProject(
  images: ProjectImage[],
  options?: DuplicateDetectionOptions
): Promise<DuplicateGroup[]> {
  const input = images.map((img) => ({
    id: img.id,
    path: img.metadata.path,
    width: img.metadata.width,
    height: img.metadata.height,
  }));
  const groups = await detectDuplicates(input, options);
  return groups.sort((a, b) => b.imageIds.length - a.imageIds.length);
}
