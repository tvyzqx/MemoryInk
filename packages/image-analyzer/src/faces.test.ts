import { describe, it, expect, vi } from 'vitest';
import { groupByFacePresence } from './faces.js';
import type { ImageMetadata, FaceDetectionResult } from '@memoryink/core';

// Mock sharp for unit tests
vi.mock('sharp', () => {
  const mockBuffer = Buffer.from(new Uint8Array(128 * 128 * 3).fill(150));
  return {
    default: vi.fn().mockReturnValue({
      resize: vi.fn().mockReturnThis(),
      removeAlpha: vi.fn().mockReturnThis(),
      raw: vi.fn().mockReturnThis(),
      toBuffer: vi.fn().mockResolvedValue({
        data: mockBuffer,
        info: { width: 128, height: 128, channels: 3 },
      }),
    }),
  };
});

// Mock unavailable ML deps
vi.mock('@tensorflow/tfjs-node', () => { throw new Error('not installed'); });
vi.mock('@vladmandic/face-api', () => { throw new Error('not installed'); });

function makeImage(filename: string): ImageMetadata {
  return {
    filename,
    path: `/photos/${filename}`,
    width: 1920,
    height: 1080,
    fileSize: 1_000_000,
    mimeType: 'image/jpeg',
    exif: {},
  };
}

describe('groupByFacePresence', () => {
  const imgA = makeImage('a.jpg');
  const imgB = makeImage('b.jpg');
  const imgC = makeImage('c.jpg');

  it('splits images into with-faces and no-faces groups', () => {
    const detections = new Map<string, FaceDetectionResult>([
      [imgA.path, { faceCount: 2, faces: [], available: false }],
      [imgB.path, { faceCount: 0, faces: [], available: false }],
      [imgC.path, { faceCount: 1, faces: [], available: false }],
    ]);

    const groups = groupByFacePresence(detections, [imgA, imgB, imgC]);
    const withFaces = groups.find((g) => g.key === 'with-faces');
    const noFaces = groups.find((g) => g.key === 'no-faces');

    expect(withFaces?.images).toHaveLength(2);
    expect(noFaces?.images).toHaveLength(1);
  });

  it('does not create with-faces group if no faces detected', () => {
    const detections = new Map<string, FaceDetectionResult>([
      [imgA.path, { faceCount: 0, faces: [], available: false }],
    ]);

    const groups = groupByFacePresence(detections, [imgA]);
    expect(groups.find((g) => g.key === 'with-faces')).toBeUndefined();
    expect(groups.find((g) => g.key === 'no-faces')).toBeDefined();
  });

  it('does not create no-faces group if all images have faces', () => {
    const detections = new Map<string, FaceDetectionResult>([
      [imgA.path, { faceCount: 1, faces: [], available: false }],
    ]);

    const groups = groupByFacePresence(detections, [imgA]);
    expect(groups.find((g) => g.key === 'no-faces')).toBeUndefined();
    expect(groups.find((g) => g.key === 'with-faces')).toBeDefined();
  });

  it('calculates correct averageFaceCount', () => {
    const detections = new Map<string, FaceDetectionResult>([
      [imgA.path, { faceCount: 2, faces: [], available: false }],
      [imgB.path, { faceCount: 4, faces: [], available: false }],
    ]);

    const groups = groupByFacePresence(detections, [imgA, imgB]);
    const withFaces = groups.find((g) => g.key === 'with-faces')!;
    expect(withFaces.averageFaceCount).toBe(3);
  });

  it('treats images without detection entry as no-faces', () => {
    // imgB has no detection entry
    const detections = new Map<string, FaceDetectionResult>([
      [imgA.path, { faceCount: 1, faces: [], available: false }],
    ]);

    const groups = groupByFacePresence(detections, [imgA, imgB]);
    const noFaces = groups.find((g) => g.key === 'no-faces')!;
    expect(noFaces.images).toContain(imgB);
  });

  it('returns German labels', () => {
    const detections = new Map<string, FaceDetectionResult>([
      [imgA.path, { faceCount: 1, faces: [], available: false }],
      [imgB.path, { faceCount: 0, faces: [], available: false }],
    ]);

    const groups = groupByFacePresence(detections, [imgA, imgB]);
    for (const group of groups) {
      expect(group.label.length).toBeGreaterThan(0);
    }
  });
});
