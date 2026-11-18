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

function getHeaders(): Record<string, string> {
  const config = getImmichConfig();
  if (!config) throw new Error('immich not configured');
  return {
    'x-immich-url': config.url,
    'x-immich-key': config.apiKey,
  };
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
  exifInfo?: {
    dateTimeOriginal?: string;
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
  if (!response.ok) throw new Error(`Failed to fetch albums: ${response.status}`);
  return response.json();
}

/** All image assets of an album (the API proxy pages through immich's search if needed) */
export async function fetchAlbumAssets(id: string): Promise<ImmichAsset[]> {
  const response = await apiFetch(`/api/immich/albums/${encodeURIComponent(id)}/assets`, {
    headers: getHeaders(),
  });
  if (!response.ok) throw new Error(`Failed to fetch album: ${response.status}`);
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
