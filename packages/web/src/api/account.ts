/**
 * Account API (stage 6): storage and quota, ZIP export of all data, „Cloud-Daten löschen“.
 */
import { API_BASE, apiFetch, AuthRequiredError } from './client.js';

export interface AccountInfo {
  user: { name: string; createdAt: string };
  storage: { usedBytes: number; quotaBytes: number | null; blobs: number; projects: number };
  resetAt: string | null;
}

/** Account and storage; null if the server is unreachable or too old */
export async function getAccount(): Promise<AccountInfo | null> {
  let res: Response;
  try {
    res = await apiFetch('/account', { cache: 'no-store' });
  } catch {
    return null;
  }
  if (res.status === 401) throw new AuthRequiredError();
  if (!res.ok) return null;
  return (await res.json()) as AccountInfo;
}

/** URL of the ZIP export (opened as a download; the session cookie goes along) */
export const ACCOUNT_EXPORT_URL = `${API_BASE}/account/export`;

export interface DeletedAccountData {
  projects: number;
  blobs: number;
  bytes: number;
  resetAt: string;
}

/** Delete all projects and images of the account on the server; `confirm` is the user name */
export async function deleteAccountData(confirm: string): Promise<DeletedAccountData> {
  const res = await apiFetch('/account/data', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm }),
  });
  if (res.status === 401) throw new AuthRequiredError();
  if (res.status === 400) throw new Error('Der Name stimmt nicht mit dem Konto überein.');
  if (!res.ok) throw new Error(`Löschen fehlgeschlagen (HTTP ${res.status})`);
  return (await res.json()) as DeletedAccountData;
}

/** Size in KB/MB/GB (base 1024, German format) */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = -1;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toLocaleString('de-DE', { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`;
}
