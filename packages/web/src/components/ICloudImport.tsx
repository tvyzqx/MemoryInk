import { useState, useCallback } from 'react';
import { useAppStore } from '../store';
import type { ProjectImage, ImageMetadata } from '@memoryink/core';
import { generateId } from '@memoryink/core';

// ============================================
// WebDAV / iCloud Photos Import
// ============================================
// iCloud Photos can be accessed as a WebDAV server via third-party proxies
// or self-hosted solutions (e.g. davc, davfs2, or direct iCloud WebDAV URL).
// The user must provide a WebDAV base URL and credentials.
//
// WebDAV methods used:
//   PROPFIND / (Depth: 1) — list directory contents
//   GET /path/to/image.jpg — download file

interface WebDavFile {
  href: string;
  name: string;
  contentType: string;
  size: number;
  isDirectory: boolean;
}

interface Props {
  onImported: () => void;
}

type Phase = 'config' | 'browsing' | 'picked';

const IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/tiff',
]);

const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.tiff', '.tif'];

function isImageFile(name: string, contentType: string): boolean {
  if (IMAGE_TYPES.has(contentType.toLowerCase().split(';')[0]?.trim() ?? '')) return true;
  const ext = name.toLowerCase().slice(name.lastIndexOf('.'));
  return IMAGE_EXTS.includes(ext);
}

/**
 * Parse a WebDAV PROPFIND XML response into a list of files.
 * Handles the standard DAV: namespace.
 */
function parsePropfind(xml: string, baseUrl: string): WebDavFile[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, 'text/xml');
  const responses = Array.from(doc.getElementsByTagNameNS('DAV:', 'response'));

  return responses
    .map((resp) => {
      const href = resp.getElementsByTagNameNS('DAV:', 'href')[0]?.textContent?.trim() ?? '';
      const displayName =
        resp.getElementsByTagNameNS('DAV:', 'displayname')[0]?.textContent?.trim() ?? href.split('/').filter(Boolean).pop() ?? '';
      const contentType =
        resp.getElementsByTagNameNS('DAV:', 'getcontenttype')[0]?.textContent?.trim() ?? '';
      const sizeText =
        resp.getElementsByTagNameNS('DAV:', 'getcontentlength')[0]?.textContent?.trim() ?? '0';
      const collection = resp.getElementsByTagNameNS('DAV:', 'collection').length > 0;

      return {
        href: href.startsWith('http') ? href : `${new URL(baseUrl).origin}${href}`,
        name: displayName,
        contentType,
        size: parseInt(sizeText, 10) || 0,
        isDirectory: collection,
      };
    })
    .filter((f) => f.href !== baseUrl && f.href !== baseUrl + '/');
}

export function ICloudImport({ onImported }: Props) {
  const { project, addImages, bookTemplates, createProject } = useAppStore();

  const [phase, setPhase] = useState<Phase>('config');
  const [baseUrl, setBaseUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [currentPath, setCurrentPath] = useState<string>('');
  const [files, setFiles] = useState<WebDavFile[]>([]);
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);

  const authHeader = `Basic ${btoa(`${username}:${password}`)}`;

  const browse = useCallback(
    async (url: string) => {
      setLoading(true);
      setError('');
      try {
        const response = await fetch(url, {
          method: 'PROPFIND',
          headers: {
            Authorization: authHeader,
            Depth: '1',
            'Content-Type': 'application/xml',
          },
          body: `<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><displayname/><getcontenttype/><getcontentlength/><resourcetype/></prop></propfind>`,
        });

        if (!response.ok) {
          throw new Error(`WebDAV error: ${response.status} ${response.statusText}`);
        }

        const xml = await response.text();
        const items = parsePropfind(xml, url);
        setFiles(items);
        setCurrentPath(url);
        setPhase('browsing');
      } catch (err: unknown) {
        setError('Verbindungsfehler: ' + String(err));
      } finally {
        setLoading(false);
      }
    },
    [authHeader]
  );

  const handleConnect = useCallback(() => {
    if (!baseUrl.trim()) {
      setError('Bitte gib eine WebDAV-URL ein.');
      return;
    }
    browse(baseUrl.trim().replace(/\/$/, '') + '/');
  }, [baseUrl, browse]);

  const toggleFile = useCallback((href: string) => {
    setSelectedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(href)) next.delete(href);
      else next.add(href);
      return next;
    });
  }, []);

  const handleImport = useCallback(async () => {
    const toImport = files.filter((f) => selectedFiles.has(f.href));
    if (!toImport.length) return;
    setImporting(true);
    setError('');

    if (!project && bookTemplates.length > 0) {
      const firstTemplate = bookTemplates[0];
      if (firstTemplate) createProject('Mein Fotobuch', firstTemplate);
    }

    try {
      const images: ProjectImage[] = toImport.map((file) => {
        // Use an authenticated proxy URL for display — in the browser we pass the auth header
        // For src display, we construct a data URL (unrealistic for large files).
        // In practice, the API backend would proxy these. For now we use the direct URL
        // which works if CORS allows it or in same-origin deployments.
        const metadata: ImageMetadata = {
          filename: file.name,
          path: file.href,
          width: 0,
          height: 0,
          fileSize: file.size,
          mimeType: file.contentType || 'image/jpeg',
          exif: {},
        };
        return { id: generateId(), metadata, used: false };
      });

      addImages(images);
      onImported();
    } catch (err: unknown) {
      setError('Fehler beim Importieren: ' + String(err));
    } finally {
      setImporting(false);
    }
  }, [files, selectedFiles, project, bookTemplates, createProject, addImages, onImported]);

  // ── Render ───────────────────────────────────────────────────────────────

  if (phase === 'config') {
    return (
      <div style={{ padding: 'var(--spacing-md)' }}>
        <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem', marginBottom: 'var(--spacing-md)' }}>
          Verbinde mit einem WebDAV-Server (z.B. iCloud via WebDAV-Proxy, Nextcloud, ownCloud).
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-sm)' }}>
          <input
            type="url"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://dav.icloud.com/..."
            style={{ padding: 'var(--spacing-sm)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)', width: '100%' }}
          />
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Benutzername / Apple-ID"
            style={{ padding: 'var(--spacing-sm)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)', width: '100%' }}
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Passwort / App-spezifisches Passwort"
            style={{ padding: 'var(--spacing-sm)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)', width: '100%' }}
          />

          {error && (
            <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem' }}>{error}</div>
          )}

          <button
            className="btn btn-primary"
            onClick={handleConnect}
            disabled={loading}
            style={{ width: '100%' }}
          >
            {loading ? 'Verbinde...' : 'Verbinden'}
          </button>
        </div>
      </div>
    );
  }

  // phase === 'browsing'
  const imageFiles = files.filter((f) => !f.isDirectory && isImageFile(f.name, f.contentType));
  const directories = files.filter((f) => f.isDirectory);

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-md)', flexWrap: 'wrap' }}>
        <button className="btn btn-secondary" onClick={() => { setPhase('config'); setFiles([]); }}>
          ← Einstellungen
        </button>
        <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {currentPath}
        </span>
        <button
          className="btn btn-primary"
          onClick={handleImport}
          disabled={selectedFiles.size === 0 || importing}
        >
          {importing ? 'Importiere...' : `${selectedFiles.size} importieren`}
        </button>
      </div>

      {error && (
        <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
          {error}
        </div>
      )}

      {/* Subdirectories */}
      {directories.length > 0 && (
        <div style={{ marginBottom: 'var(--spacing-sm)' }}>
          {directories.map((dir) => (
            <button
              key={dir.href}
              className="btn btn-secondary"
              style={{ display: 'block', width: '100%', textAlign: 'left', marginBottom: '2px', fontSize: '0.875rem' }}
              onClick={() => browse(dir.href)}
            >
              📁 {dir.name}/
            </button>
          ))}
        </div>
      )}

      {/* Image files */}
      {imageFiles.length === 0 && !loading && (
        <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem', textAlign: 'center', padding: 'var(--spacing-lg)' }}>
          Keine Bilder in diesem Verzeichnis.
        </p>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          gap: '4px',
          maxHeight: '300px',
          overflowY: 'auto',
        }}
      >
        {imageFiles.map((file) => {
          const isSelected = selectedFiles.has(file.href);
          return (
            <div
              key={file.href}
              onClick={() => toggleFile(file.href)}
              style={{
                aspectRatio: '1',
                background: 'var(--color-surface)',
                border: isSelected ? '2px solid var(--color-primary)' : '2px solid transparent',
                borderRadius: 'var(--radius-sm)',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '0.6rem',
                color: 'var(--color-text-muted)',
                overflow: 'hidden',
                padding: '2px',
                textAlign: 'center',
                position: 'relative',
              }}
              title={file.name}
            >
              <span style={{ wordBreak: 'break-all' }}>📷 {file.name}</span>
              {isSelected && (
                <div style={{
                  position: 'absolute',
                  top: 2,
                  right: 2,
                  background: 'var(--color-primary)',
                  borderRadius: '50%',
                  width: 14,
                  height: 14,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'white',
                  fontSize: '9px',
                }}>
                  ✓
                </div>
              )}
            </div>
          );
        })}
      </div>

      {imageFiles.length > 0 && (
        <div style={{ marginTop: 'var(--spacing-sm)', display: 'flex', gap: 'var(--spacing-sm)' }}>
          <button
            className="btn btn-secondary"
            style={{ fontSize: '0.75rem' }}
            onClick={() => setSelectedFiles(new Set(imageFiles.map((f) => f.href)))}
          >
            Alle auswählen
          </button>
          <button
            className="btn btn-secondary"
            style={{ fontSize: '0.75rem' }}
            onClick={() => setSelectedFiles(new Set())}
          >
            Auswahl aufheben
          </button>
        </div>
      )}
    </div>
  );
}
