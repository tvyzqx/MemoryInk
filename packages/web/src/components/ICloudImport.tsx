import { useState, useCallback, useMemo, useRef } from 'react';
import {
  listFolder,
  collectImages,
  downloadFile,
  folderName,
  folderUrl,
  thumbnailUrl,
  type WebDavAuth,
  type WebDavEntry,
} from '../api/webdav';
import { isImageName, type RemoteImageSource } from '../api/remote-import';
import { useRemoteImport, progressLabel } from '../hooks/useRemoteImport';
import { RemoteThumb, useThumbnailCache } from './RemoteThumb';

// ============================================
// WebDAV / iCloud Photos Import
// ============================================
// Any WebDAV server (Nextcloud, ownCloud, NAS, iCloud via a WebDAV bridge). The browser
// talks to it directly; the server has to allow the MemoryInk origin via CORS.

interface Props {
  /** Name typed in the import step (an unchanged default is replaced by the folder name) */
  projectName: string;
  onImported: () => void;
}

const inputStyle = {
  padding: 'var(--spacing-sm)',
  borderRadius: 'var(--radius-md)',
  border: '1px solid var(--color-border)',
  width: '100%',
} as const;

const MAX_SUBFOLDER_IMAGES = 2000;

export function ICloudImport({ projectName, onImported }: Props) {
  const [phase, setPhase] = useState<'config' | 'browsing'>('config');
  const [baseUrl, setBaseUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [rootUrl, setRootUrl] = useState('');
  const [currentPath, setCurrentPath] = useState('');
  const [entries, setEntries] = useState<WebDavEntry[]>([]);
  /** Images of the current folder that are NOT chosen (everything is chosen by default) */
  const [unchosen, setUnchosen] = useState<Set<string>>(new Set());
  const [withSubfolders, setWithSubfolders] = useState(false);
  const [loading, setLoading] = useState(false);
  const [collecting, setCollecting] = useState('');
  const [browseError, setBrowseError] = useState('');
  const browseRequest = useRef(0);

  const auth: WebDavAuth = useMemo(() => ({ username, password }), [username, password]);
  const authRef = useRef(auth);
  authRef.current = auth;
  const entriesRef = useRef<Map<string, WebDavEntry>>(new Map());

  const thumbs = useThumbnailCache(
    useCallback(async (href: string) => {
      const entry = entriesRef.current.get(href);
      if (!entry) throw new Error('unknown');
      const response = await downloadFile(entry, authRef.current);
      if (!response.ok) throw new Error(String(response.status));
      return thumbnailUrl(await response.blob());
    }, []),
  );
  const { run, cancel, progress, importing, error, setError } = useRemoteImport(projectName, onImported);

  const browse = useCallback(
    async (url: string) => {
      const request = ++browseRequest.current;
      setLoading(true);
      setBrowseError('');
      setError('');
      try {
        const items = await listFolder(url, auth);
        if (request !== browseRequest.current) return;
        for (const item of items) entriesRef.current.set(item.href, item);
        setEntries(items);
        setCurrentPath(folderUrl(url));
        setUnchosen(new Set());
        setPhase('browsing');
      } catch (err) {
        if (request === browseRequest.current) setBrowseError(err instanceof Error ? err.message : String(err));
      } finally {
        if (request === browseRequest.current) setLoading(false);
      }
    },
    [auth, setError],
  );

  const handleConnect = useCallback(() => {
    if (!baseUrl.trim()) {
      setBrowseError('Bitte gib eine WebDAV-URL ein.');
      return;
    }
    const root = folderUrl(baseUrl);
    setRootUrl(root);
    browse(root);
  }, [baseUrl, browse]);

  const imageFiles = entries.filter((f) => !f.isDirectory && isImageName(f.name, f.contentType));
  const directories = entries.filter((f) => f.isDirectory);
  const chosenFiles = imageFiles.filter((f) => !unchosen.has(f.href));

  const toggleFile = (href: string) =>
    setUnchosen((prev) => {
      const next = new Set(prev);
      if (next.has(href)) next.delete(href);
      else next.add(href);
      return next;
    });

  const handleImport = useCallback(async () => {
    let files = chosenFiles;
    if (withSubfolders && directories.length) {
      setCollecting('Durchsuche Unterordner …');
      try {
        const sub = await Promise.all(
          directories.map((dir) =>
            collectImages(dir.href, auth, {
              maxDepth: 4,
              maxImages: MAX_SUBFOLDER_IMAGES,
              onFolder: (folder) => setCollecting(`Durchsuche ${folderName(folder)} …`),
            }),
          ),
        );
        files = [...files, ...sub.flatMap((s) => s.images)].slice(0, MAX_SUBFOLDER_IMAGES);
      } catch (err) {
        setError('Unterordner konnten nicht gelesen werden: ' + (err instanceof Error ? err.message : String(err)));
        return;
      } finally {
        setCollecting('');
      }
    }
    const sources: RemoteImageSource[] = files.map((file) => ({
      name: file.name,
      mimeType: file.contentType,
      load: (signal?: AbortSignal) => downloadFile(file, auth, signal),
    }));
    await run(sources, folderName(currentPath));
  }, [chosenFiles, withSubfolders, directories, auth, run, currentPath, setError]);

  // ── Render ───────────────────────────────────────────────────────────────

  if (phase === 'config') {
    return (
      <div style={{ padding: 'var(--spacing-md)' }}>
        <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem', marginBottom: 'var(--spacing-md)' }}>
          Verbinde mit einem WebDAV-Server (z.B. Nextcloud, ownCloud, NAS oder iCloud über eine WebDAV-Brücke) und wähle einen
          Ordner. Der Server muss Zugriffe von dieser Seite erlauben (CORS).
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-sm)' }}>
          <input
            type="url"
            aria-label="WebDAV-URL"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://cloud.example.de/remote.php/dav/files/name/Fotos"
            style={inputStyle}
          />
          <input
            type="text"
            aria-label="Benutzername"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Benutzername / Apple-ID"
            style={inputStyle}
          />
          <input
            type="password"
            aria-label="Passwort"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Passwort / App-spezifisches Passwort"
            style={inputStyle}
          />

          {browseError && <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem' }}>{browseError}</div>}

          <button className="btn btn-primary" onClick={handleConnect} disabled={loading} style={{ width: '100%' }}>
            {loading ? 'Verbinde...' : 'Verbinden'}
          </button>
        </div>
      </div>
    );
  }

  const busy = importing || !!collecting;
  const atRoot = currentPath === rootUrl;
  const parent = atRoot ? null : folderUrl(currentPath).replace(/[^/]+\/$/, '');
  const count = chosenFiles.length;
  const label = withSubfolders && directories.length ? `${count} + Unterordner importieren` : count === 1 ? '1 Bild importieren' : `${count} Bilder importieren`;

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-md)', flexWrap: 'wrap' }}>
        <button
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => {
            browseRequest.current++;
            setPhase('config');
            setEntries([]);
            setLoading(false);
          }}
        >
          ← Einstellungen
        </button>
        <span style={{ fontWeight: 500 }} title={currentPath}>
          📁 {folderName(currentPath) || currentPath}
        </span>
        {busy ? (
          <>
            <span style={{ marginLeft: 'auto', fontSize: '0.875rem' }} role="status">
              {collecting || progressLabel(progress, '')}
            </span>
            {importing && (
              <button className="btn btn-secondary" onClick={cancel}>
                Abbrechen
              </button>
            )}
          </>
        ) : (
          <button
            className="btn btn-primary"
            onClick={handleImport}
            disabled={loading || (count === 0 && !(withSubfolders && directories.length))}
            style={{ marginLeft: 'auto' }}
          >
            {label}
          </button>
        )}
      </div>

      {(browseError || error) && (
        <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>{browseError || error}</div>
      )}

      {/* Folders */}
      {(parent || directories.length > 0) && (
        <div style={{ marginBottom: 'var(--spacing-sm)', display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
          {parent && (
            <button className="btn btn-secondary" style={{ fontSize: '0.8125rem' }} disabled={busy || loading} onClick={() => browse(parent)}>
              ↑ Übergeordneter Ordner
            </button>
          )}
          {directories.map((dir) => (
            <button
              key={dir.href}
              className="btn btn-secondary"
              style={{ fontSize: '0.8125rem' }}
              disabled={busy || loading}
              onClick={() => browse(dir.href)}
            >
              📁 {dir.name}
            </button>
          ))}
        </div>
      )}

      {directories.length > 0 && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-xs)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
          <input type="checkbox" checked={withSubfolders} disabled={busy} onChange={(e) => setWithSubfolders(e.target.checked)} />
          Bilder aus Unterordnern mit importieren
        </label>
      )}

      {loading ? (
        <div style={{ textAlign: 'center', padding: 'var(--spacing-lg)', color: 'var(--color-text-muted)' }}>Lade Ordner...</div>
      ) : imageFiles.length === 0 ? (
        <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem', textAlign: 'center', padding: 'var(--spacing-lg)' }}>
          Keine Bilder in diesem Ordner.
        </p>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 'var(--spacing-sm)', alignItems: 'center', marginBottom: 'var(--spacing-sm)' }}>
            <span style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
              {count} von {imageFiles.length} gewählt
            </span>
            <button className="btn btn-secondary" style={{ fontSize: '0.75rem' }} disabled={busy} onClick={() => setUnchosen(new Set())}>
              Alle auswählen
            </button>
            <button
              className="btn btn-secondary"
              style={{ fontSize: '0.75rem' }}
              disabled={busy}
              onClick={() => setUnchosen(new Set(imageFiles.map((f) => f.href)))}
            >
              Auswahl aufheben
            </button>
          </div>
          <div className="remote-grid" role="group" aria-label="Bilder im Ordner">
            {imageFiles.map((file) => (
              <RemoteThumb
                key={file.href}
                id={file.href}
                title={file.name}
                cache={thumbs}
                selected={!unchosen.has(file.href)}
                disabled={busy}
                onToggle={() => toggleFile(file.href)}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
