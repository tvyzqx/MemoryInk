import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  getImmichConfig,
  setImmichConfig,
  clearImmichConfig,
  fetchAccountConnection,
  saveAccountConnection,
  deleteAccountConnection,
  fetchKeyStatus,
  fetchAlbums,
  fetchAlbumAssets,
  fetchThumbnailBlobSmall,
  type ImmichAlbum,
  type ImmichAsset,
  type ImmichKeyStatus,
} from '../api/immich';
import { getSession } from '../api/client';
import { useRemoteImport } from '../hooks/useRemoteImport';
import { useThumbnailCache, type ThumbnailCache } from './RemoteThumb';
import { AssetPicker, inputStyle, type RemoteImport } from './ImmichAssetPicker';
import { ImmichSearchPanel } from './ImmichSearchPanel';

interface Props {
  /** Name typed in the import step (an unchanged default is replaced by the album name) */
  projectName: string;
  onImported: () => void;
}


const mutedStyle = { color: 'var(--color-text-muted)', fontSize: '0.875rem' } as const;
const errorStyle = { color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' } as const;

/** Where the connection lives: this browser (localStorage) or the user's account on the server */
type Source = 'browser' | 'account';

interface Connection {
  source: Source;
  url: string;
}

const PERMISSION_LABELS: Record<string, string> = {
  'asset.read': 'Fotos suchen (asset.read)',
  'asset.view': 'Vorschaubilder (asset.view)',
  'asset.download': 'Originale laden (asset.download)',
  'album.read': 'Alben lesen (album.read)',
  'person.read': 'Personen (person.read)',
};

export function ImmichImport({ projectName, onImported }: Props) {
  const [connection, setConnection] = useState<Connection | null>(() => {
    const local = getImmichConfig();
    return local ? { source: 'browser', url: local.url } : null;
  });
  const [checking, setChecking] = useState(!connection);
  const [canUseAccount, setCanUseAccount] = useState(false);
  const [keyStatus, setKeyStatus] = useState<ImmichKeyStatus | null>(null);

  // Setup form
  const [url, setUrl] = useState(getImmichConfig()?.url ?? '');
  const [apiKey, setApiKey] = useState('');
  const [storeInAccount, setStoreInAccount] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState('');

  const [tab, setTab] = useState<'albums' | 'search'>('albums');
  const [albums, setAlbums] = useState<ImmichAlbum[]>([]);
  const [albumsError, setAlbumsError] = useState('');

  const thumbs = useThumbnailCache(fetchThumbnailBlobSmall);
  const remote = useRemoteImport(projectName, onImported);

  // A connection stored in the account (logged in) is used on every device
  useEffect(() => {
    let alive = true;
    getSession().then((session) => {
      if (!alive) return;
      setCanUseAccount(!!session && session.authenticated && session.authMode !== 'none');
      if (getImmichConfig()) return;
      fetchAccountConnection()
        .then((stored) => {
          if (alive && stored) {
            setConnection({ source: 'account', url: stored.url });
            setUrl(stored.url);
          }
        })
        .finally(() => alive && setChecking(false));
    });
    return () => {
      alive = false;
    };
  }, []);

  const loadAlbums = useCallback(async () => {
    try {
      setAlbums(await fetchAlbums());
      setAlbumsError('');
    } catch (err) {
      setAlbumsError('Fehler beim Laden der Alben: ' + (err instanceof Error ? err.message : String(err)));
    }
  }, []);

  useEffect(() => {
    if (!connection) return;
    loadAlbums();
    let alive = true;
    fetchKeyStatus().then((s) => alive && s && setKeyStatus(s));
    return () => {
      alive = false;
    };
  }, [connection, loadAlbums]);

  const handleConnect = async () => {
    const cleanUrl = url.trim().replace(/\/+$/, '');
    const key = apiKey.trim();
    if (!cleanUrl || !key) {
      setConnectError('URL und API-Key erforderlich');
      return;
    }
    setConnecting(true);
    setConnectError('');
    try {
      if (canUseAccount && storeInAccount) {
        const status = await saveAccountConnection(cleanUrl, key);
        clearImmichConfig();
        setKeyStatus(status);
        setConnection({ source: 'account', url: status.url });
      } else {
        setImmichConfig({ url: cleanUrl, apiKey: key });
        try {
          await fetchAlbums();
        } catch (err) {
          clearImmichConfig();
          throw err;
        }
        setConnection({ source: 'browser', url: cleanUrl });
      }
      setApiKey('');
    } catch (err) {
      setConnectError(
        'Verbindung fehlgeschlagen. Bitte URL und API-Key prüfen.' + (err instanceof Error && err.message ? ` (${err.message})` : ''),
      );
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    if (connection?.source === 'account') await deleteAccountConnection();
    clearImmichConfig();
    setConnection(null);
    setKeyStatus(null);
    setAlbums([]);
  };

  if (checking) {
    return <div style={{ ...mutedStyle, padding: 'var(--spacing-md) 0' }}>Prüfe immich-Verbindung …</div>;
  }

  if (!connection) {
    return (
      <div className="immich-setup">
        <h3 style={{ marginBottom: 'var(--spacing-md)' }}>immich verbinden</h3>
        <p style={{ ...mutedStyle, marginBottom: 'var(--spacing-md)' }}>
          Gib die URL deiner immich-Instanz und einen API-Key ein (immich: Kontoeinstellungen &gt; API-Schlüssel). Ein
          Schlüssel genügt für alle Alben und Suchen; er braucht nur Leserechte: asset.read, asset.view, asset.download,
          album.read und für die Personensuche person.read.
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

        {canUseAccount && (
          <label
            style={{ display: 'flex', gap: 'var(--spacing-sm)', alignItems: 'flex-start', marginBottom: 'var(--spacing-md)', fontSize: '0.875rem' }}
          >
            <input type="checkbox" checked={storeInAccount} onChange={(e) => setStoreInAccount(e.target.checked)} />
            <span>Im Konto speichern – auf allen Geräten verbunden, der Schlüssel bleibt auf dem Server. Sonst nur in diesem Browser.</span>
          </label>
        )}

        {connectError && <div style={errorStyle}>{connectError}</div>}

        <button className="btn btn-primary" onClick={handleConnect} disabled={connecting} style={{ width: '100%' }}>
          {connecting ? 'Verbinde...' : 'Verbinden'}
        </button>
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-sm)', flexWrap: 'wrap' }}>
        <span style={mutedStyle} data-testid="immich-connection">
          {hostOf(connection.url)} · {connection.source === 'account' ? 'im Konto gespeichert' : 'in diesem Browser'}
        </span>
        <button className="btn btn-secondary" onClick={handleDisconnect} style={{ fontSize: '0.75rem', marginLeft: 'auto' }}>
          Trennen
        </button>
      </div>

      <PermissionHint status={keyStatus} />

      <div role="tablist" aria-label="immich-Auswahl" style={{ display: 'flex', gap: 'var(--spacing-xs)', marginBottom: 'var(--spacing-md)' }}>
        {(
          [
            ['albums', 'Alben'],
            ['search', 'Suchen'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`btn ${tab === id ? 'btn-primary' : 'btn-secondary'}`}
            style={{ fontSize: '0.8125rem' }}
            disabled={remote.importing}
            onClick={() => {
              remote.setError('');
              setTab(id);
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'albums' ? (
        <AlbumBrowser albums={albums} error={albumsError} thumbs={thumbs} remote={remote} />
      ) : (
        <ImmichSearchPanel albums={albums} thumbs={thumbs} remote={remote} />
      )}
    </div>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function PermissionHint({ status }: { status: ImmichKeyStatus | null }) {
  if (!status || (!status.missing.length && !status.missingOptional.length)) return null;
  const required = status.missing.length > 0;
  return (
    <div
      role={required ? 'alert' : 'note'}
      data-testid="immich-permissions"
      style={{
        fontSize: '0.8125rem',
        marginBottom: 'var(--spacing-md)',
        padding: 'var(--spacing-sm)',
        borderRadius: 'var(--radius-md)',
        border: `1px solid ${required ? 'var(--color-danger)' : 'var(--color-border)'}`,
      }}
    >
      {required ? 'Dem API-Key fehlen Rechte: ' : 'Optional fehlt: '}
      {[...status.missing, ...status.missingOptional].map((p) => PERMISSION_LABELS[p] ?? p).join(', ')}. In immich unter
      Kontoeinstellungen &gt; API-Schlüssel ergänzen{status.keyName ? ` (Schlüssel „${status.keyName}“)` : ''}.
    </div>
  );
}

function AlbumBrowser({
  albums,
  error,
  thumbs,
  remote,
}: {
  albums: ImmichAlbum[];
  error: string;
  thumbs: ThumbnailCache;
  remote: RemoteImport;
}) {
  const [albumFilter, setAlbumFilter] = useState('');
  const [selectedAlbum, setSelectedAlbum] = useState<ImmichAlbum | null>(null);
  const [albumAssets, setAlbumAssets] = useState<ImmichAsset[]>([]);
  const [loadingAlbum, setLoadingAlbum] = useState(false);
  const albumRequest = useRef(0);
  const { setError } = remote;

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
    } catch (err) {
      if (request === albumRequest.current) {
        setError('Fehler beim Laden des Albums: ' + (err instanceof Error ? err.message : String(err)));
      }
    } finally {
      if (request === albumRequest.current) setLoadingAlbum(false);
    }
  };

  const visibleAlbums = useMemo(() => {
    const q = albumFilter.trim().toLowerCase();
    return q ? albums.filter((a) => a.albumName.toLowerCase().includes(q)) : albums;
  }, [albums, albumFilter]);

  if (selectedAlbum) {
    return (
      <AssetPicker
        title={selectedAlbum.albumName}
        groupLabel="Bilder im Album"
        collectionName={selectedAlbum.albumName}
        assets={albumAssets}
        loading={loadingAlbum}
        loadingText="Lade Album..."
        emptyText="Keine Bilder in diesem Album."
        thumbs={thumbs}
        remote={remote}
        onBack={() => {
          albumRequest.current++;
          setSelectedAlbum(null);
          setAlbumAssets([]);
          setLoadingAlbum(false);
          setError('');
        }}
        backLabel="← Alben"
      />
    );
  }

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
      </div>

      {error && <div style={errorStyle}>{error}</div>}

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
