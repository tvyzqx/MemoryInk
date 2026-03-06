import sharp from 'sharp';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import type { FaceDetectionResult, FaceRegion, ImageMetadata } from '@memoryink/core';

// ============================================
// Face Detection
// ============================================
//
// Tries @vladmandic/face-api + @tensorflow/tfjs-node (optional ML deps).
// Falls back to skin-tone heuristic if ML packages are not installed.
// ============================================

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyModule = any;

let faceApi: AnyModule = null;
let tf: AnyModule = null;
let modelsLoaded = false;
let mlAvailable: boolean | null = null;

const DEFAULT_MODELS_DIR = path.join(os.homedir(), '.memoryink', 'face-models');

async function tryLoadMlDeps(modelsDir: string): Promise<boolean> {
  if (mlAvailable !== null) return mlAvailable;

  try {
    [tf, faceApi] = await Promise.all([
      import('@tensorflow/tfjs-node' as string),
      import('@vladmandic/face-api' as string),
    ]);

    const tinyFaceDir = path.join(modelsDir, 'tiny_face_detector');
    try {
      await fs.access(tinyFaceDir);
    } catch {
      console.warn(
        '[faces] Model directory not found — falling back to heuristic detection. ' +
        `Place models in: ${tinyFaceDir}`
      );
      mlAvailable = false;
      return false;
    }

    await faceApi.nets.tinyFaceDetector.loadFromDisk(modelsDir);
    modelsLoaded = true;
    mlAvailable = true;
    return true;
  } catch {
    mlAvailable = false;
    return false;
  }
}

// ============================================
// ML-based detection
// ============================================

async function detectFacesMl(
  filePath: string,
  imgWidth: number,
  imgHeight: number
): Promise<FaceRegion[]> {
  if (!faceApi || !tf || !modelsLoaded) return [];

  const { data, info } = await sharp(filePath)
    .resize(640, 640, { fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const tensor = tf.tensor3d(new Uint8Array(data.buffer), [info.height, info.width, 3]);

  try {
    const detections = await faceApi.detectAllFaces(
      tensor,
      new faceApi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 })
    );

    return (detections as AnyModule[]).map((det: AnyModule) => ({
      x: (det.box.x / info.width) * 100,
      y: (det.box.y / info.height) * 100,
      width: (det.box.width / info.width) * 100,
      height: (det.box.height / info.height) * 100,
      confidence: det.score as number,
    }));
  } finally {
    tf.dispose(tensor);
  }
}

// ============================================
// Heuristic skin-tone fallback
// ============================================

async function detectFacesHeuristic(filePath: string): Promise<FaceRegion[]> {
  const SIZE = 128;
  const { data, info } = await sharp(filePath)
    .resize(SIZE, SIZE, { fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const total = info.width * info.height;
  let skinPixels = 0;

  for (let i = 0; i < total * 3; i += 3) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;

    // Skin-tone detection (Kovac et al. 2003, RGB colour space)
    const isSkin =
      r > 95 && g > 40 && b > 20 &&
      r > g && r > b &&
      Math.abs(r - g) > 15 &&
      r - Math.min(g, b) > 20 &&
      r < 250;

    if (isSkin) skinPixels++;
  }

  const skinFraction = skinPixels / total;
  if (skinFraction < 0.03) return [];

  const estimatedFaces = Math.max(1, Math.round(skinFraction / 0.08));
  const confidence = Math.min(0.6, skinFraction * 3);

  return Array.from({ length: estimatedFaces }, (_, i) => ({
    x: 20 + (i * 20) % 60,
    y: 15,
    width: 30,
    height: 40,
    confidence,
  }));
}

// ============================================
// Public API
// ============================================

export interface FaceDetectionOptions {
  modelsDir?: string;
}

export async function detectFaces(
  filePath: string,
  width: number,
  height: number,
  options: FaceDetectionOptions = {}
): Promise<FaceDetectionResult> {
  const modelsDir = options.modelsDir ?? DEFAULT_MODELS_DIR;
  const mlOk = await tryLoadMlDeps(modelsDir);

  const faces = mlOk
    ? await detectFacesMl(filePath, width, height)
    : await detectFacesHeuristic(filePath);

  return { faceCount: faces.length, faces, available: mlOk };
}

export async function detectFacesBatch(
  images: { filePath: string; width: number; height: number }[],
  options?: FaceDetectionOptions
): Promise<Map<string, FaceDetectionResult>> {
  const results = new Map<string, FaceDetectionResult>();
  for (const img of images) {
    try {
      results.set(img.filePath, await detectFaces(img.filePath, img.width, img.height, options));
    } catch (err) {
      console.warn(`[faces] Failed for ${img.filePath}:`, err);
      results.set(img.filePath, { faceCount: 0, faces: [], available: false });
    }
  }
  return results;
}

// ============================================
// Grouping by face presence
// ============================================

export interface FaceGroup {
  key: string;
  label: string;
  images: ImageMetadata[];
  averageFaceCount: number;
}

export function groupByFacePresence(
  detections: Map<string, FaceDetectionResult>,
  images: ImageMetadata[]
): FaceGroup[] {
  const withFaces: ImageMetadata[] = [];
  const noFaces: ImageMetadata[] = [];
  let totalFaces = 0;

  for (const img of images) {
    const det = detections.get(img.path);
    if (det && det.faceCount > 0) {
      withFaces.push(img);
      totalFaces += det.faceCount;
    } else {
      noFaces.push(img);
    }
  }

  const groups: FaceGroup[] = [];

  if (withFaces.length > 0) {
    groups.push({
      key: 'with-faces',
      label: 'Mit Personen',
      images: withFaces,
      averageFaceCount: totalFaces / withFaces.length,
    });
  }

  if (noFaces.length > 0) {
    groups.push({
      key: 'no-faces',
      label: 'Ohne Personen',
      images: noFaces,
      averageFaceCount: 0,
    });
  }

  return groups;
}

export async function downloadFaceModels(targetDir = DEFAULT_MODELS_DIR): Promise<void> {
  await fs.mkdir(targetDir, { recursive: true });
  console.log(`Downloading face detection models to ${targetDir}…`);
  console.log('Please download the tiny_face_detector model from:');
  console.log('https://github.com/vladmandic/face-api/tree/master/model');
  console.log(`Place the files in: ${targetDir}/tiny_face_detector/`);
}
