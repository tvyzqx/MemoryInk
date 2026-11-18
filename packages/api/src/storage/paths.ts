import * as path from 'node:path';

// Default storage locations (shared by the API and the CLI)

export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.DATA_DIR || './data';
}

export function blobDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.BLOB_DIR || path.join(dataDir(env), 'blobs');
}

export function previewDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.PREVIEW_DIR || path.join(dataDir(env), 'previews');
}
