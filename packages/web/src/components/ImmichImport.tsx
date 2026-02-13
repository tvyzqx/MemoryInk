import { useState, useEffect, useCallback } from 'react';
import {
  getImmichConfig,
  setImmichConfig,
  clearImmichConfig,
  fetchAlbums,
  fetchAlbum,
  fetchThumbnailBlob,
  fetchThumbnailBlobSmall,
  type ImmichAlbum,
  type ImmichAsset,
} from '../api/immich';
import { useAppStore } from '../store';
import type { ProjectImage, ImageMetadata } from '@memoryink/core';
import { generateId } from '@memoryink/core';

interface Props {
  onImported: () => void;
}

export function ImmichImport({ onImported }: Props) {
  const { project, addImages, bookTemplates, createProject } = useAppStore();
  const [projectName] = useState('Mein Fotobuch');

  // Connection state
  const existingConfig = getImmichConfig();
  const [url, setUrl] = useState(existingConfig?.url ?? '');
  const [apiKey, setApiKey] = useState(existingConfig?.apiKey ?? '');
  const [connected, setConnected] = useState(!!existingConfig);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState('');

  // Album state
  const [albums, setAlbums] = useState<ImmichAlbum[]>([]);
  const [selectedAlbum, setSelectedAlbum] = useState<ImmichAlbum | null>(null);
  const [albumAssets, setAlbumAssets] = useState<ImmichAsset[]>([]);
  const [loadingAlbum, setLoadingAlbum] = useState(false);
  const [importing, setImporting] = useState(false);

  // Thumbnail cache
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});

  const loadAlbums = useCallback(async () => {
    try {
      const data = await fetchAlbums();
      setAlbums(data);
      setError('');
    } catch (err: any) {
      setError('Fehler beim Laden der Alben: ' + err.message);
    }
  }, []);

  // Load albums on mount if already configured
  useEffect(() => {
    if (connected) {
      loadAlbums();
    }
  }, [connected, loadAlbums]);

  const handleConnect = async () => {
    if (!url || !apiKey) {
      setError('URL und API-Key erforderlich');
      return;
    }
    setConnecting(true);
    setError('');

    setImmichConfig({ url: url.replace(/\/+$/, ''), apiKey });

    try {
      await fetchAlbums().then((data) => {
        setAlbums(data);
        setConnected(true);
      });
    } catch {
      clearImmichConfig();
      setError('Verbindung fehlgeschlagen. Bitte URL und API-Key prüfen.');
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
    setThumbnails({});
  };

  const handleSelectAlbum = async (album: ImmichAlbum) => {
    setLoadingAlbum(true);
    setSelectedAlbum(album);
    try {
      const data = await fetchAlbum(album.id);
      const imageAssets = (data.assets ?? []).filter((a) => a.type === 'IMAGE');
      setAlbumAssets(imageAssets);

      // Load thumbnails for visible assets
      const first24 = imageAssets.slice(0, 24);
      for (const asset of first24) {
        if (!thumbnails[asset.id]) {
          fetchThumbnailBlobSmall(asset.id).then((blobUrl) => {
            setThumbnails((prev) => ({ ...prev, [asset.id]: blobUrl }));
          });
        }
      }
    } catch (err: any) {
      setError('Fehler beim Laden des Albums: ' + err.message);
    } finally {
      setLoadingAlbum(false);
    }
  };

  const handleImportAlbum = async () => {
    if (!albumAssets.length) return;
    setImporting(true);

    // Create project if not exists
    if (!project && bookTemplates.length > 0) {
      const firstTemplate = bookTemplates[0];
      if (firstTemplate) {
        createProject(projectName, firstTemplate);
      }
    }

    try {
      // Load preview thumbnails for all assets
      const images: ProjectImage[] = await Promise.all(
        albumAssets.map(async (asset) => {
          const thumbnailUrl = thumbnails[asset.id] || await fetchThumbnailBlob(asset.id);

          const metadata: ImageMetadata = {
            filename: asset.originalFileName,
            path: thumbnailUrl,
            width: 0,
            height: 0,
            fileSize: 0,
            mimeType: asset.originalMimeType || 'image/jpeg',
            exif: {
              dateTaken: asset.exifInfo?.dateTimeOriginal
                ? new Date(asset.exifInfo.dateTimeOriginal)
                : undefined,
              make: asset.exifInfo?.make,
              model: asset.exifInfo?.model,
              gps: asset.exifInfo?.latitude
                ? { latitude: asset.exifInfo.latitude, longitude: asset.exifInfo.longitude! }
                : undefined,
            },
          };

          return {
            id: generateId(),
            metadata,
            used: false,
          };
        })
      );

      addImages(images);
      onImported();
    } catch (err: any) {
      setError('Fehler beim Importieren: ' + err.message);
    } finally {
      setImporting(false);
    }
  };

  // Load album thumbnails
  useEffect(() => {
    if (!albums.length) return;
    for (const album of albums) {
      if (album.albumThumbnailAssetId && !thumbnails[album.albumThumbnailAssetId]) {
        fetchThumbnailBlobSmall(album.albumThumbnailAssetId).then((blobUrl) => {
          setThumbnails((prev) => ({ ...prev, [album.albumThumbnailAssetId!]: blobUrl }));
        });
      }
    }
  }, [albums, thumbnails]);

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
          <input
            type="url"
            placeholder="https://foto.example.de"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            style={{
              width: '100%',
              padding: 'var(--spacing-sm) var(--spacing-md)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--color-border)',
              fontSize: '0.875rem',
            }}
          />
        </div>

        <div style={{ marginBottom: 'var(--spacing-md)' }}>
          <label style={{ display: 'block', marginBottom: 'var(--spacing-xs)', fontWeight: 500, fontSize: '0.875rem' }}>
            API-Key
          </label>
          <input
            type="password"
            placeholder="API-Schlüssel"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            style={{
              width: '100%',
              padding: 'var(--spacing-sm) var(--spacing-md)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--color-border)',
              fontSize: '0.875rem',
            }}
          />
        </div>

        {error && (
          <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
            {error}
          </div>
        )}

        <button className="btn btn-primary" onClick={handleConnect} disabled={connecting} style={{ width: '100%' }}>
          {connecting ? 'Verbinde...' : 'Verbinden'}
        </button>
      </div>
    );
  }

  // Connected, viewing album contents
  if (selectedAlbum) {
    return (
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-md)' }}>
          <button className="btn btn-secondary" onClick={() => { setSelectedAlbum(null); setAlbumAssets([]); }}>
            ← Alben
          </button>
          <span style={{ fontWeight: 500 }}>{selectedAlbum.albumName}</span>
          <span style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
            {albumAssets.length} Bilder
          </span>
          <button
            className="btn btn-primary"
            onClick={handleImportAlbum}
            disabled={importing || !albumAssets.length}
            style={{ marginLeft: 'auto' }}
          >
            {importing ? 'Importiere...' : `${albumAssets.length} Bilder importieren`}
          </button>
        </div>

        {loadingAlbum ? (
          <div style={{ textAlign: 'center', padding: 'var(--spacing-xl)', color: 'var(--color-text-muted)' }}>
            Lade Album...
          </div>
        ) : (
          <div className="image-grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
            {albumAssets.map((asset) => (
              <div
                key={asset.id}
                className="image-thumbnail"
                style={{
                  background: thumbnails[asset.id]
                    ? `url(${thumbnails[asset.id]}) center/cover`
                    : 'var(--color-background)',
                }}
              />
            ))}
          </div>
        )}

        {error && (
          <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem', marginTop: 'var(--spacing-sm)' }}>
            {error}
          </div>
        )}
      </div>
    );
  }

  // Connected, viewing album list
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--spacing-md)' }}>
        <span style={{ fontWeight: 500 }}>{albums.length} Alben</span>
        <button className="btn btn-secondary" onClick={handleDisconnect} style={{ fontSize: '0.75rem' }}>
          Trennen
        </button>
      </div>

      {error && (
        <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
          {error}
        </div>
      )}

      <div className="album-grid">
        {albums.map((album) => (
          <div
            key={album.id}
            className="album-card"
            onClick={() => handleSelectAlbum(album)}
          >
            <div
              className="album-card-thumb"
              style={{
                background: album.albumThumbnailAssetId && thumbnails[album.albumThumbnailAssetId]
                  ? `url(${thumbnails[album.albumThumbnailAssetId]}) center/cover`
                  : 'var(--color-background)',
              }}
            />
            <div className="album-card-info">
              <div style={{ fontWeight: 500, fontSize: '0.875rem' }}>{album.albumName}</div>
              <div style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem' }}>
                {album.assetCount} Bilder
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
