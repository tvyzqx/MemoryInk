// Google Photos Picker API client — uses backend at /api/google-photos/*

import { API_BASE, apiFetch } from './client.js';

export interface PickerSession {
  id: string;
  pickerUri: string;
  mediaItemsSet?: boolean;
  pollingConfig?: {
    pollInterval: string;
    timeoutIn: string;
  };
}

export interface PickedMediaItem {
  id: string;
  baseUrl: string;
  mimeType: string;
  mediaFile?: {
    baseUrl: string;
    mimeType: string;
    filename: string;
  };
}

export async function isGooglePhotosConfigured(): Promise<boolean> {
  try {
    const response = await apiFetch(`/api/google-photos/configured`);
    const data = await response.json();
    return data.configured;
  } catch {
    return false;
  }
}

export async function getAuthStatus(): Promise<{ authenticated: boolean; configured: boolean }> {
  const response = await apiFetch(`/api/google-photos/status`);
  return response.json();
}

export async function getAuthUrl(): Promise<string> {
  const response = await apiFetch(`/api/google-photos/auth-url`);
  if (!response.ok) throw new Error('Failed to get auth URL');
  const data = await response.json();
  return data.url;
}

export async function disconnect(): Promise<void> {
  await apiFetch(`/api/google-photos/disconnect`, { method: 'POST' });
}

export async function createPickerSession(): Promise<PickerSession> {
  const response = await apiFetch(`/api/google-photos/sessions`, {
    method: 'POST',
  });
  if (!response.ok) throw new Error('Failed to create picker session');
  return response.json();
}

export async function pollSession(sessionId: string): Promise<PickerSession> {
  const response = await apiFetch(`/api/google-photos/sessions/${sessionId}`);
  if (!response.ok) throw new Error('Failed to poll session');
  return response.json();
}

export async function getMediaItems(sessionId: string): Promise<PickedMediaItem[]> {
  const items: PickedMediaItem[] = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams();
    if (pageToken) params.set('pageToken', pageToken);

    const response = await apiFetch(`/api/google-photos/sessions/${sessionId}/media-items?${params}`
    );
    if (!response.ok) throw new Error('Failed to get media items');

    const data = await response.json();
    if (data.mediaItems) items.push(...data.mediaItems);
    pageToken = data.nextPageToken;
  } while (pageToken);

  return items;
}

export function getProxyImageUrl(baseUrl: string, width = 400, height = 400): string {
  return `${API_BASE}/api/google-photos/proxy-image?url=${encodeURIComponent(baseUrl)}&w=${width}&h=${height}`;
}

/** Original file (with EXIF) of a picked item through the API proxy */
export function getProxyDownloadUrl(baseUrl: string): string {
  return `${API_BASE}/api/google-photos/proxy-image?url=${encodeURIComponent(baseUrl)}&download=1`;
}
