// immich API client — uses backend proxy at /api/immich/*
// Config stored in localStorage, sent as headers to the proxy

const STORAGE_KEY_URL = 'memoryink_immich_url';
const STORAGE_KEY_KEY = 'memoryink_immich_key';

// Backend API base URL
const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3001';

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
  assets?: ImmichAsset[];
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
  const response = await fetch(`${API_BASE}/api/immich/albums`, {
    headers: getHeaders(),
  });
  if (!response.ok) throw new Error(`Failed to fetch albums: ${response.status}`);
  return response.json();
}

export async function fetchAlbum(id: string): Promise<ImmichAlbum> {
  const response = await fetch(`${API_BASE}/api/immich/albums/${id}`, {
    headers: getHeaders(),
  });
  if (!response.ok) throw new Error(`Failed to fetch album: ${response.status}`);
  return response.json();
}

export function getAssetThumbnailUrl(assetId: string): string {
  const config = getImmichConfig();
  if (!config) return '';
  // Encode config in URL params since <img src> can't send custom headers
  // We'll use a special proxy endpoint that reads from query params as fallback
  return `${API_BASE}/api/immich/assets/${assetId}/thumbnail?size=preview`;
}

export function getAssetOriginalUrl(assetId: string): string {
  return `${API_BASE}/api/immich/assets/${assetId}/original`;
}

// For <img> tags we need to fetch as blob since we can't add headers to src
export async function fetchThumbnailBlob(assetId: string): Promise<string> {
  const response = await fetch(
    `${API_BASE}/api/immich/assets/${assetId}/thumbnail?size=preview`,
    { headers: getHeaders() }
  );
  if (!response.ok) throw new Error('Failed to fetch thumbnail');
  const blob = await response.blob();
  return URL.createObjectURL(blob);
}

export async function fetchThumbnailBlobSmall(assetId: string): Promise<string> {
  const response = await fetch(
    `${API_BASE}/api/immich/assets/${assetId}/thumbnail?size=thumbnail`,
    { headers: getHeaders() }
  );
  if (!response.ok) throw new Error('Failed to fetch thumbnail');
  const blob = await response.blob();
  return URL.createObjectURL(blob);
}
