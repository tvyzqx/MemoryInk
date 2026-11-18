/**
 * Account API (stage 6): storage and quota, ZIP export of all data, „Cloud-Daten löschen“.
 */
import { API_BASE, apiFetch, AuthRequiredError, CSRF_HEADER, CSRF_VALUE } from './client.js';

export interface AccountInfo {
  user: { name: string; createdAt: string };
  storage: {
    usedBytes: number;
    quotaBytes: number | null;
    blobs: number;
    projects: number;
    /** Own templates in the account's library (servers before the library sync: absent) */
    pageTemplates?: number;
    bookTemplates?: number;
  };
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

export interface ImportedProject {
  id: string;
  name: string;
  result: 'created' | 'revived' | 'exists' | 'renamed' | 'invalid';
  newId?: string;
  missingImages?: number;
  error?: string;
}

export interface AccountImportReport {
  sourceUser: string | null;
  exportedAt: string | null;
  projects: ImportedProject[];
  images: { imported: number; existing: number; invalid: number; bytes: number };
  /** Template library: added and skipped (id exists or invalid) */
  templates?: { pageTemplates: number; bookTemplates: number; skipped: number };
  warnings: string[];
  overQuota: boolean;
}

export class AccountImportError extends Error {
  constructor(
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

/**
 * Upload an account export (ZIP from „Alle Daten herunterladen“) to restore its projects and
 * originals. XMLHttpRequest instead of fetch() for the upload progress (0–1).
 */
export function importAccountZip(file: Blob, onProgress?: (share: number) => void): Promise<AccountImportReport> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/account/import`);
    xhr.withCredentials = true;
    xhr.setRequestHeader(CSRF_HEADER, CSRF_VALUE);
    xhr.setRequestHeader('Content-Type', 'application/zip');
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new TypeError('Der Server ist nicht erreichbar.'));
    xhr.onload = () => {
      const body = (xhr.response ?? {}) as Record<string, unknown>;
      if (xhr.status === 200) return resolve(body as unknown as AccountImportReport);
      if (xhr.status === 401) return reject(new AuthRequiredError());
      const code = typeof body.error === 'string' ? body.error : null;
      let message: string;
      switch (code) {
        case 'quota_exceeded':
          message = `Nicht genug Cloud-Speicher: Der Import braucht ${formatBytes(Number(body.neededBytes))}, belegt sind ${formatBytes(Number(body.usedBytes))} von ${formatBytes(Number(body.quotaBytes))}.`;
          break;
        case 'invalid_zip':
        case 'not_an_export':
          message = 'Die Datei ist kein MemoryInk-Konto-Export (ZIP aus „Alle Daten herunterladen“).';
          break;
        case 'unsupported_version':
          message = 'Der Export stammt von einer neueren MemoryInk-Version. Bitte den Server aktualisieren.';
          break;
        case 'import_running':
          message = 'Für dieses Konto läuft bereits ein Import.';
          break;
        default:
          message =
            xhr.status === 413
              ? 'Die Datei ist zu groß für diesen Server (IMPORT_MAX_BYTES).'
              : typeof body.message === 'string'
                ? body.message
                : `Import fehlgeschlagen (HTTP ${xhr.status})`;
      }
      reject(new AccountImportError(message, code));
    };
    xhr.send(file);
  });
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
