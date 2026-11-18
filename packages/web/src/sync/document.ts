/**
 * Conversion between the local project (editor/IndexedDB) and the document stored on the sync server.
 */
import type { BookProject, ProjectImage } from '@memoryink/core';

/** URLs that only exist in this browser session (object URLs) */
function isSessionUrl(url: string | undefined): boolean {
  return !!url && (url.startsWith('blob:') || url.startsWith('data:'));
}

/**
 * The server document of a local project.
 *
 * - `metadata.sha256` comes from the local image store (`hashes`, image id → hash), falling back to
 *   the hash already in the project (images synced from another device, original not loaded yet).
 * - `metadata.path` is emptied for images with a hash (the original is the blob on the server; the
 *   editor's object URLs are only valid in this session). Session URLs of other images are dropped too.
 */
export function toSyncDocument(project: BookProject, hashes: ReadonlyMap<string, string>): Record<string, unknown> {
  const plain = JSON.parse(JSON.stringify(project)) as Record<string, unknown> & { images: ProjectImage[] };
  plain.images = plain.images.map((img) => {
    const sha256 = hashes.get(img.id) ?? img.metadata.sha256;
    const metadata = { ...img.metadata };
    if (sha256) {
      metadata.sha256 = sha256;
      metadata.path = '';
    } else if (isSessionUrl(metadata.path)) {
      metadata.path = '';
    }
    if (isSessionUrl(metadata.thumbnailPath)) delete metadata.thumbnailPath;
    return { ...img, metadata };
  });
  return plain;
}

/** JSON with sorted object keys — stable text for comparing documents */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    return v;
  });
}

/** Hashes of all images of a document (deduplicated) */
export function documentHashes(doc: { images?: unknown }): string[] {
  const images = Array.isArray(doc.images) ? (doc.images as ProjectImage[]) : [];
  return [...new Set(images.map((i) => i.metadata?.sha256).filter((h): h is string => typeof h === 'string'))];
}

/** Project from a server document (dates stay ISO strings, as after loading from IndexedDB) */
export function fromSyncDocument(doc: Record<string, unknown>): BookProject {
  return structuredClone(doc) as unknown as BookProject;
}
