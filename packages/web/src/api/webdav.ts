/**
 * WebDAV access for the import (Nextcloud, ownCloud, iCloud via a WebDAV bridge, NAS …).
 * The browser talks to the server directly, so the server must allow the MemoryInk origin
 * via CORS (PROPFIND, GET, Authorization header).
 */

import { isImageName } from './remote-import';

export interface WebDavEntry {
  /** Absolute URL */
  href: string;
  name: string;
  contentType: string;
  size: number;
  isDirectory: boolean;
  lastModified?: string;
}

export interface WebDavAuth {
  username: string;
  password: string;
}

const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop>' +
  '<displayname/><getcontenttype/><getcontentlength/><getlastmodified/><resourcetype/></prop></propfind>';

function authHeaders(auth: WebDavAuth): Record<string, string> {
  if (!auth.username && !auth.password) return {};
  // btoa only takes Latin-1; encode UTF-8 first (umlauts in passwords)
  const bytes = new TextEncoder().encode(`${auth.username}:${auth.password}`);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return { Authorization: `Basic ${btoa(binary)}` };
}

/** Folder URL with exactly one trailing slash */
export function folderUrl(url: string): string {
  return url.trim().replace(/\/+$/, '') + '/';
}

function samePath(a: string, b: string): boolean {
  const norm = (u: string) => {
    try {
      return decodeURIComponent(new URL(u).pathname).replace(/\/+$/, '');
    } catch {
      return u.replace(/\/+$/, '');
    }
  };
  return norm(a) === norm(b);
}

/** Parse a PROPFIND (Depth: 1) answer; the folder itself is left out */
export function parsePropfind(xml: string, folder: string): WebDavEntry[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Ungültige WebDAV-Antwort');
  const text = (el: Element, tag: string) => el.getElementsByTagNameNS('DAV:', tag)[0]?.textContent?.trim() ?? '';

  return Array.from(doc.getElementsByTagNameNS('DAV:', 'response'))
    .map((resp): WebDavEntry => {
      const rawHref = text(resp, 'href');
      const href = new URL(rawHref, folder).toString();
      let segment = rawHref.replace(/\/+$/, '').split('/').pop() ?? '';
      try {
        segment = decodeURIComponent(segment);
      } catch {
        /* keep the raw segment */
      }
      return {
        href,
        name: text(resp, 'displayname') || segment,
        contentType: text(resp, 'getcontenttype'),
        size: parseInt(text(resp, 'getcontentlength'), 10) || 0,
        isDirectory: resp.getElementsByTagNameNS('DAV:', 'collection').length > 0,
        lastModified: text(resp, 'getlastmodified') || undefined,
      };
    })
    .filter((entry) => entry.href && !samePath(entry.href, folder))
    .sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name, 'de', { numeric: true }));
}

export class WebDavError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'WebDavError';
  }
}

/** List a folder (one level) */
export async function listFolder(url: string, auth: WebDavAuth, signal?: AbortSignal): Promise<WebDavEntry[]> {
  const folder = folderUrl(url);
  let response: Response;
  try {
    response = await fetch(folder, {
      method: 'PROPFIND',
      headers: { ...authHeaders(auth), Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      body: PROPFIND_BODY,
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new WebDavError('Server nicht erreichbar (oder CORS nicht freigegeben).');
  }
  if (response.status === 401 || response.status === 403) {
    throw new WebDavError('Anmeldung abgelehnt. Bitte Benutzername und Passwort prüfen.', response.status);
  }
  if (!response.ok) throw new WebDavError(`WebDAV-Fehler ${response.status}`, response.status);
  return parsePropfind(await response.text(), folder);
}

export interface CollectOptions {
  /** Subfolder depth (0 = only this folder) */
  maxDepth?: number;
  /** Stop after this many images */
  maxImages?: number;
  signal?: AbortSignal;
  onFolder?: (folder: string, imagesSoFar: number) => void;
}

/** All images of a folder and (optionally) its subfolders, folder by folder */
export async function collectImages(
  url: string,
  auth: WebDavAuth,
  { maxDepth = 5, maxImages = 2000, signal, onFolder }: CollectOptions = {},
): Promise<{ images: WebDavEntry[]; truncated: boolean }> {
  const images: WebDavEntry[] = [];
  const seen = new Set<string>();
  const queue: Array<{ url: string; depth: number }> = [{ url: folderUrl(url), depth: 0 }];
  while (queue.length) {
    const { url: folder, depth } = queue.shift()!;
    if (seen.has(folder)) continue;
    seen.add(folder);
    onFolder?.(folder, images.length);
    const entries = await listFolder(folder, auth, signal);
    for (const entry of entries) {
      if (entry.isDirectory) {
        if (depth < maxDepth) queue.push({ url: folderUrl(entry.href), depth: depth + 1 });
      } else if (isImageName(entry.name, entry.contentType)) {
        if (images.length >= maxImages) return { images, truncated: true };
        images.push(entry);
      }
    }
  }
  return { images, truncated: false };
}

/** Download a file with the WebDAV credentials */
export function downloadFile(entry: WebDavEntry, auth: WebDavAuth, signal?: AbortSignal): Promise<Response> {
  return fetch(entry.href, { headers: authHeaders(auth), signal });
}

/** Name of a folder URL for display and as project name („Urlaub 2026“) */
export function folderName(url: string): string {
  const segment = folderUrl(url).replace(/\/$/, '').split('/').pop() ?? '';
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Small preview of an image blob as object URL (keeps memory low for large originals) */
export async function thumbnailUrl(blob: Blob, size = 240): Promise<string> {
  try {
    const bitmap = await createImageBitmap(blob, { resizeWidth: size, resizeQuality: 'medium' });
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    bitmap.close();
    const small = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    if (small) return URL.createObjectURL(small);
  } catch {
    /* fall back to the original */
  }
  return URL.createObjectURL(blob);
}
