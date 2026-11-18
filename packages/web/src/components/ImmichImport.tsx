import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  getImmichConfig,
  setImmichConfig,
  clearImmichConfig,
  fetchAlbums,
  fetchAlbumAssets,
  fetchAssetForImport,
  fetchThumbnailBlobSmall,
  type ImmichAlbum,
  type ImmichAsset,
} from '../api/immich';
import { useRemoteImport, progressLabel } from '../hooks/useRemoteImport';
import { RemoteThumb, useThumbnailCache, type ThumbnailCache } from './RemoteThumb';

interface Props {
  /** Name typed in the import step (an unchanged default is replaced by the album name) */
  projectName: string;
  onImported: () => void;
}

const inputStyle = {
  width: '100%',
  padding: 'var(--spacing-sm) var(--spacing-md)',
  borderRadius: 'var(--radius-md)',
  border: '1px solid var(--color-border)',
  fontSize: '0.875rem',
} as const;

export function ImmichImport({ projectName, onImported }: Props) {
  // Connection state
  const existingConfig = getImmichConfig();
  const [url, setUrl] = useState(existingConfig?.url ?? '');
  const [apiKey, setApiKey] = useState(existingConfig?.apiKey ?? '');
  const [connected, setConnected] = useState(!!existingConfig);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState('');

  // Album state
  const [albums, setAlbums] = useState<ImmichAlbum[]>([]);
  const [albumFilter, setAlbumFilter] = useState('');
  const [selectedAlbum, setSelectedAlbum] = useState<ImmichAlbum | null>(null);
  const [albumAssets, setAlbumAssets] = useState<ImmichAsset[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [loadingAlbum, setLoadingAlbum] = useState(false);

  const thumbs = useThumbnailCache(fetchThumbnailBlobSmall);
  const { run, cancel, progress, importing, error, setError } = useRemoteImport(projectName, onImported);
  const albumRequest = useRef(0);

  const loadAlbums = useCallback(async () => {
    try {
      setAlbums(await fetchAlbums());
      setConnectError('');
    } catch (err) {
      setConnectError('Fehler beim Laden der Alben: ' + (err instanceof Error ? err.message : String(err)));
    }
  }, []);

  useEffect(() => {
    if (connected) loadAlbums();
  }, [connected, loadAlbums]);

  const handleConnect = async () => {
    if (!url || !apiKey) {
      setConnectError('URL und API-Key erforderlich');
      return;
    }
    setConnecting(true);
    setConnectError('');
    setImmichConfig({ url: url.replace(/\/+$/, ''), apiKey });
    try {
      setAlbums(await fetchAlbums());
      setConnected(true);
    } catch {
      clearImmichConfig();
      setConnectError('Verbindung fehlgeschlagen. Bitte URL und API-Key prüfen.');
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = () => {
    clearImmichConfig();
    setConnected(false);
    setAlbums([]);
    setSelectedAlbum(null);
    setAlbumAssets([]);
  };

  const handleSelectAlbum = async (album: ImmichAlbum) => {
    const request = ++albumRequest.current;
    setLoadingAlbum(true);
    setSelectedAlbum(album);
    setAlbumAssets([]);
    setError('');
    try {
      const assets = await fetchAlbumAssets(album.id);
      if (request !== albumRequest.current) return;
      setAlbumAssets(assets);
      setChosen(new Set(assets.map((a) => a.id)));
    } catch (err) {
      if (request === albumRequest.current) {
        setError('Fehler beim Laden des Albums: ' + (err instanceof Error ? err.message : String(err)));
      }
    } finally {
      if (request === albumRequest.current) setLoadingAlbum(false);
    }
  };

  const toggle = (id: string) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const handleImport = () => {
    if (!selectedAlbum) return;
    const assets = albumAssets.filter((a) => chosen.has(a.id));
    run(
      assets.map((asset) => ({
        name: asset.originalFileName || `${asset.id}.jpg`,
        mimeType: asset.originalMimeType,
        load: (signal?: AbortSignal) => fetchAssetForImport(asset, signal),
      })),
      selectedAlbum.albumName,
    );
  };

  const visibleAlbums = useMemo(() => {
    const q = albumFilter.trim().toLowerCase();
    return q ? albums.filter((a) => a.albumName.toLowerCase().includes(q)) : albums;
  }, [albums, albumFilter]);

  // Not connected — show setup form
  if (!connected) {
    return (
      <div className="immich-setup">
        <h3 style={{ marginBottom: 'var(--spacing-md)' }}>immich verbinden</h3>
        <p style={{ color: 'var(--color-text-muted)', marginBottom: 'var(--spacing-md)', fontSize: '0.875rem' }}>
          Gib die URL deiner immich-Instanz und einen API-Key ein. Den Key findest du unter Einstellungen &gt; API-Schlüssel.
        </p>

        <div style={{ marginBottom: 'var(--spacing-sm)' }}>
          <label style={{ display: 'block', marginBottom: 'var(--spacing-xs)', fontWeight: 500, fontSize: '0.875rem' }}>
            Server-URL
          </label>
          <input type="url" placeholder="https://foto.example.de" value={url} onChange={(e) => setUrl(e.target.value)} style={inputStyle} />
        </div>

        <div style={{ marginBottom: 'var(--spacing-md)' }}>
          <label style={{ display: 'block', marginBottom: 'var(--spacing-xs)', fontWeight: 500, fontSize: '0.875rem' }}>
            API-Key
          </label>
          <input type="password" placeholder="API-Schlüssel" value={apiKey} onChange={(e) => setApiKey(e.target.value)} style={inputStyle} />
        </div>

        {connectError && (
          <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>{connectError}</div>
        )}

        <button className="btn btn-primary" onClick={handleConnect} disabled={connecting} style={{ width: '100%' }}>
          {connecting ? 'Verbinde...' : 'Verbinden'}
        </button>
      </div>
    );
  }

  // Connected, viewing album contents
  if (selectedAlbum) {
    const count = chosen.size;
    return (
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-md)', flexWrap: 'wrap' }}>
          <button
            className="btn btn-secondary"
            disabled={importing}
            onClick={() => {
              albumRequest.current++;
              setSelectedAlbum(null);
              setAlbumAssets([]);
              setLoadingAlbum(false);
              setError('');
            }}
          >
            ← Alben
          </button>
          <span style={{ fontWeight: 500 }}>{selectedAlbum.albumName}</span>
          <span style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
            {count} von {albumAssets.length} gewählt
          </span>
          {importing ? (
            <>
              <span style={{ marginLeft: 'auto', fontSize: '0.875rem' }} role="status">
                {progressLabel(progress, '')}
              </span>
              <button className="btn btn-secondary" onClick={cancel}>
                Abbrechen
              </button>
            </>
          ) : (
            <button className="btn btn-primary" onClick={handleImport} disabled={!count || loadingAlbum} style={{ marginLeft: 'auto' }}>
              {count === 1 ? '1 Bild importieren' : `${count} Bilder importieren`}
            </button>
          )}
        </div>

        {error && (
          <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>{error}</div>
        )}

        {loadingAlbum ? (
          <div style={{ textAlign: 'center', padding: 'var(--spacing-xl)', color: 'var(--color-text-muted)' }}>Lade Album...</div>
        ) : albumAssets.length === 0 ? (
          <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem', textAlign: 'center', padding: 'var(--spacing-lg)' }}>
            Keine Bilder in diesem Album.
          </p>
        ) : (
          <>
            <div style={{ display: 'flex', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-sm)' }}>
              <button
                className="btn btn-secondary"
                style={{ fontSize: '0.75rem' }}
                disabled={importing}
                onClick={() => setChosen(new Set(albumAssets.map((a) => a.id)))}
              >
                Alle auswählen
              </button>
              <button className="btn btn-secondary" style={{ fontSize: '0.75rem' }} disabled={importing} onClick={() => setChosen(new Set())}>
                Auswahl aufheben
              </button>
            </div>
            <div className="remote-grid" role="group" aria-label="Bilder im Album">
              {albumAssets.map((asset) => (
                <RemoteThumb
                  key={asset.id}
                  id={asset.id}
                  title={asset.originalFileName}
                  cache={thumbs}
                  selected={chosen.has(asset.id)}
                  disabled={importing}
                  onToggle={() => toggle(asset.id)}
                />
              ))}
            </div>
          </>
        )}
      </div>
    );
  }

  // Connected, viewing album list
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-md)' }}>
        <span style={{ fontWeight: 500 }}>{albums.length} Alben</span>
        {albums.length > 6 && (
          <input
            type="search"
            placeholder="Alben filtern"
            aria-label="Alben filtern"
            value={albumFilter}
            onChange={(e) => setAlbumFilter(e.target.value)}
            style={{ ...inputStyle, flex: 1, width: 'auto', padding: '4px var(--spacing-sm)' }}
          />
        )}
        <button className="btn btn-secondary" onClick={handleDisconnect} style={{ fontSize: '0.75rem', marginLeft: 'auto' }}>
          Trennen
        </button>
      </div>

      {connectError && (
        <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>{connectError}</div>
      )}

      <div className="album-grid">
        {visibleAlbums.map((album) => {
          const period = albumPeriod(album);
          return (
            <button key={album.id} type="button" className="album-card" onClick={() => handleSelectAlbum(album)}>
              <AlbumCover assetId={album.albumThumbnailAssetId} cache={thumbs} />
              <div className="album-card-info">
                <div style={{ fontWeight: 500, fontSize: '0.875rem' }}>{album.albumName}</div>
                <div style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem' }}>
                  {album.assetCount} {album.assetCount === 1 ? 'Bild' : 'Bilder'}
                  {period && ` · ${period}`}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function AlbumCover({ assetId, cache }: { assetId?: string; cache: ThumbnailCache }) {
  const [src, setSrc] = useState<string | undefined>(assetId ? cache.get(assetId) : undefined);
  useEffect(() => {
    if (!assetId) return;
    let alive = true;
    cache.load(assetId).then((u) => {
      if (alive && u) setSrc(u);
    });
    return () => {
      alive = false;
    };
  }, [assetId, cache]);
  return <div className="album-card-thumb" style={{ background: src ? `url(${src}) center/cover` : 'var(--color-background)' }} />;
}

const monthFormat = new Intl.DateTimeFormat('de-DE', { month: 'short', year: 'numeric' });

/** „Juni 2026“ or „Juni 2026 – Aug. 2026“ from immich's startDate/endDate */
function albumPeriod(album: ImmichAlbum): string {
  if (!album.startDate) return '';
  const start = new Date(album.startDate);
  const end = album.endDate ? new Date(album.endDate) : start;
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return '';
  const a = monthFormat.format(start);
  const b = monthFormat.format(end);
  return a === b ? a : `${a} – ${b}`;
}
