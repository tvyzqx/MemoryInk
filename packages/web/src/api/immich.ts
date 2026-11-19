// immich API client — uses backend proxy at /api/immich/*
// Config stored in localStorage, sent as headers to the proxy

const STORAGE_KEY_URL = 'memoryink_immich_url';
const STORAGE_KEY_KEY = 'memoryink_immich_key';

import { apiFetch } from './client.js';

export interface ImmichConfig {
  url: string;
  apiKey: string;
}

export function getImmichConfig(): ImmichConfig | null {
  const url = localStorage.getItem(STORAGE_KEY_URL);
  const apiKey = localStorage.getItem(STORAGE_KEY_KEY);
  if (!url || !apiKey) return null;
  return { url, apiKey };
}

export function setImmichConfig(config: ImmichConfig) {
  localStorage.setItem(STORAGE_KEY_URL, config.url);
  localStorage.setItem(STORAGE_KEY_KEY, config.apiKey);
}

export function clearImmichConfig() {
  localStorage.removeItem(STORAGE_KEY_URL);
  localStorage.removeItem(STORAGE_KEY_KEY);
}

export function isImmichConfigured(): boolean {
  return getImmichConfig() !== null;
}

/**
 * Headers of a connection held in this browser. Without one the API uses the connection
 * stored in the user's account (see saveAccountConnection).
 */
function getHeaders(): Record<string, string> {
  const config = getImmichConfig();
  if (!config) return {};
  return {
    'x-immich-url': config.url,
    'x-immich-key': config.apiKey,
  };
}

async function errorText(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { message?: string; error?: string };
    return body.message || body.error || `${fallback}: ${response.status}`;
  } catch {
    return `${fallback}: ${response.status}`;
  }
}

/** Rights a key has (null: unknown) and which of the needed ones are missing */
export interface ImmichKeyStatus {
  url: string;
  keyHint: string;
  source: 'headers' | 'account';
  keyName: string | null;
  permissions: string[] | null;
  missing: string[];
  missingOptional: string[];
}

/** Connection stored in the account (URL and the last characters of the key) */
export async function fetchAccountConnection(): Promise<{ url: string; keyHint: string } | null> {
  try {
    const response = await apiFetch('/api/immich/connection');
    if (!response.ok) return null;
    return ((await response.json()) as { stored: { url: string; keyHint: string } | null }).stored;
  } catch {
    return null;
  }
}

/** Check URL and key against immich and store them in the account */
export async function saveAccountConnection(url: string, apiKey: string): Promise<ImmichKeyStatus> {
  const response = await apiFetch('/api/immich/connection', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, apiKey }),
  });
  if (!response.ok) throw new Error(await errorText(response, 'Speichern fehlgeschlagen'));
  return response.json();
}

export async function deleteAccountConnection(): Promise<void> {
  await apiFetch('/api/immich/connection', { method: 'DELETE' });
}

/** Rights of the key in use; null if immich cannot tell */
export async function fetchKeyStatus(): Promise<ImmichKeyStatus | null> {
  try {
    const response = await apiFetch('/api/immich/status', { headers: getHeaders() });
    return response.ok ? response.json() : null;
  } catch {
    return null;
  }
}

export interface ImmichSearch {
  /** Content search (immich smart search), e.g. „Strand Sonnenuntergang“ */
  query?: string;
  description?: string;
  ocr?: string;
  fileName?: string;
  city?: string;
  /** ISO timestamps */
  takenAfter?: string;
  takenBefore?: string;
  albumIds?: string[];
  personIds?: string[];
  isFavorite?: boolean;
  limit?: number;
}

export interface ImmichSearchResult {
  assets: ImmichAsset[];
  truncated: boolean;
  mode: 'smart' | 'metadata';
}

export async function searchAssets(search: ImmichSearch): Promise<ImmichSearchResult> {
  const response = await apiFetch('/api/immich/search', {
    method: 'POST',
    headers: { ...getHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(search),
  });
  if (!response.ok) throw new Error(await errorText(response, 'Suche fehlgeschlagen'));
  return response.json();
}

export interface ImmichPerson {
  id: string;
  name: string;
}

export async function fetchPeople(): Promise<ImmichPerson[]> {
  const response = await apiFetch('/api/immich/people', { headers: getHeaders() });
  if (!response.ok) throw new Error(await errorText(response, 'Personen nicht verfügbar'));
  return response.json();
}

export async function fetchCities(): Promise<string[]> {
  const response = await apiFetch('/api/immich/cities', { headers: getHeaders() });
  if (!response.ok) throw new Error(await errorText(response, 'Orte nicht verfügbar'));
  return response.json();
}

export interface ImmichAlbum {
  id: string;
  albumName: string;
  description?: string;
  assetCount: number;
  albumThumbnailAssetId?: string;
  /** First and last capture date of the album (ISO) */
  startDate?: string;
  endDate?: string;
}

export interface ImmichAsset {
  id: string;
  type: string;
  originalFileName: string;
  originalMimeType: string;
  fileCreatedAt?: string;
  exifInfo?: {
    dateTimeOriginal?: string;
    description?: string;
    city?: string;
    make?: string;
    model?: string;
    latitude?: number;
    longitude?: number;
    imageName?: string;
  };
}

export async function fetchAlbums(): Promise<ImmichAlbum[]> {
  const response = await apiFetch(`/api/immich/albums`, {
    headers: getHeaders(),
  });
  if (!response.ok) throw new Error(await errorText(response, 'Alben nicht verfügbar'));
  return response.json();
}

/** All image assets of an album (the API proxy pages through immich's search if needed) */
export async function fetchAlbumAssets(id: string): Promise<ImmichAsset[]> {
  const response = await apiFetch(`/api/immich/albums/${encodeURIComponent(id)}/assets`, {
    headers: getHeaders(),
  });
  if (!response.ok) throw new Error(await errorText(response, 'Album nicht verfügbar'));
  return response.json();
}

/**
 * Original file of an asset for the import. Browsers cannot show HEIC/HEIF (and RAW), so for
 * those the full-size JPEG rendition is used (immich ≥ 1.120), else the large preview.
 */
export async function fetchAssetForImport(asset: ImmichAsset, signal?: AbortSignal): Promise<Response> {
  const headers = getHeaders();
  const mime = (asset.originalMimeType || '').toLowerCase();
  const browserSafe = /^image\/(jpeg|png|webp|gif|avif)$/.test(mime);
  if (browserSafe) {
    return apiFetch(`/api/immich/assets/${encodeURIComponent(asset.id)}/original`, { headers, signal });
  }
  const full = await apiFetch(`/api/immich/assets/${encodeURIComponent(asset.id)}/thumbnail?size=fullsize`, {
    headers,
    signal,
  });
  if (full.ok) return full;
  return apiFetch(`/api/immich/assets/${encodeURIComponent(asset.id)}/thumbnail?size=preview`, { headers, signal });
}

// For <img> tags we need to fetch as blob since we can't add headers to src
export async function fetchThumbnailBlobSmall(assetId: string): Promise<string> {
  const response = await apiFetch(`/api/immich/assets/${assetId}/thumbnail?size=thumbnail`,
    { headers: getHeaders() }
  );
  if (!response.ok) throw new Error('Failed to fetch thumbnail');
  const blob = await response.blob();
  return URL.createObjectURL(blob);
}
