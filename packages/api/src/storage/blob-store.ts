import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

// ============================================
// Content-addressed blob storage
// ============================================
// Small interface so that an S3-compatible backend can be added later (decision 12).
// Keys are lower-case SHA-256 hex digests of the content.

export const SHA256_HEX = /^[0-9a-f]{64}$/;

export interface BlobStore {
  /** Whether content with this hash is stored */
  has(sha256: string): Promise<boolean>;
  /**
   * Move a fully written and verified temp file into the store. If the content already exists,
   * the temp file is deleted. Returns true if the content was new.
   */
  put(sha256: string, tempFile: string): Promise<boolean>;
  /** Readable stream of the content, or null if missing */
  open(sha256: string): Promise<{ stream: NodeJS.ReadableStream; size: number } | null>;
  /** Delete the content (no-op if missing) */
  remove(sha256: string): Promise<void>;
  /**
   * A file system path with the content (for sharp and the export), or null if missing.
   * A remote backend (S3) would download into a temp file here.
   */
  localPath(sha256: string): Promise<string | null>;
  /** Path for a new temp file (on the same file system as the store, for an atomic rename) */
  tempPath(): Promise<string>;
}

function assertHash(sha256: string): void {
  if (!SHA256_HEX.test(sha256)) throw new Error(`Invalid sha256: ${sha256}`);
}

/** Blobs as files under `<root>/<ab>/<cd>/<sha256>` */
export class FsBlobStore implements BlobStore {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  pathFor(sha256: string): string {
    assertHash(sha256);
    return path.join(this.root, sha256.slice(0, 2), sha256.slice(2, 4), sha256);
  }

  async has(sha256: string): Promise<boolean> {
    try {
      return (await fsp.stat(this.pathFor(sha256))).isFile();
    } catch {
      return false;
    }
  }

  async put(sha256: string, tempFile: string): Promise<boolean> {
    const target = this.pathFor(sha256);
    if (await this.has(sha256)) {
      await fsp.rm(tempFile, { force: true });
      return false;
    }
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.rename(tempFile, target);
    return true;
  }

  async open(sha256: string) {
    const file = this.pathFor(sha256);
    try {
      const stat = await fsp.stat(file);
      if (!stat.isFile()) return null;
      return { stream: fs.createReadStream(file), size: stat.size };
    } catch {
      return null;
    }
  }

  async localPath(sha256: string): Promise<string | null> {
    return (await this.has(sha256)) ? this.pathFor(sha256) : null;
  }

  async remove(sha256: string): Promise<void> {
    await fsp.rm(this.pathFor(sha256), { force: true });
  }

  async tempPath(): Promise<string> {
    const dir = path.join(this.root, 'tmp');
    await fsp.mkdir(dir, { recursive: true });
    return path.join(dir, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.part`);
  }
}
