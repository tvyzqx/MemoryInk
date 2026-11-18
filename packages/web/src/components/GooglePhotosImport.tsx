import { useState, useEffect, useCallback, useRef } from 'react';
import {
  isGooglePhotosConfigured,
  getAuthStatus,
  getAuthUrl,
  disconnect,
  createPickerSession,
  pollSession,
  getMediaItems,
  getProxyImageUrl,
  getProxyDownloadUrl,
  type PickedMediaItem,
} from '../api/google-photos';
import { apiFetch } from '../api/client';
import type { RemoteImageSource } from '../api/remote-import';
import { useRemoteImport, progressLabel } from '../hooks/useRemoteImport';

interface Props {
  /** Name typed in the import step */
  projectName: string;
  onImported: () => void;
}

type Phase = 'loading' | 'not-configured' | 'not-connected' | 'connected' | 'picking' | 'picked';

export function GooglePhotosImport({ projectName, onImported }: Props) {
  const { run, cancel, progress, importing, error: importError, setError: setImportError } = useRemoteImport(
    projectName,
    onImported,
  );

  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  const [pickedItems, setPickedItems] = useState<PickedMediaItem[]>([]);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Check configuration and auth status on mount
  useEffect(() => {
    (async () => {
      const configured = await isGooglePhotosConfigured();
      if (!configured) {
        setPhase('not-configured');
        return;
      }
      const status = await getAuthStatus();
      setPhase(status.authenticated ? 'connected' : 'not-connected');
    })();
  }, []);

  // Listen for OAuth popup messages
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.data?.type === 'google-photos-connected') {
        setPhase('connected');
        setError('');
      } else if (event.data?.type === 'google-photos-error') {
        setError('Verbindung fehlgeschlagen');
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  // Cleanup polling on unmount
  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  const handleConnect = useCallback(async () => {
    try {
      const url = await getAuthUrl();
      window.open(url, 'google-photos-auth', 'width=500,height=700');
    } catch (err: any) {
      setError(err.message);
    }
  }, []);

  const handleDisconnect = useCallback(async () => {
    await disconnect();
    setPhase('not-connected');
    setPickedItems([]);
  }, []);

  const handlePickPhotos = useCallback(async () => {
    setError('');
    try {
      const session = await createPickerSession();

      // Open picker in new tab
      window.open(session.pickerUri, '_blank');
      setPhase('picking');

      // Poll for completion
      const interval = parseInt(session.pollingConfig?.pollInterval || '5000', 10) || 5000;
      pollRef.current = setInterval(async () => {
        try {
          const updated = await pollSession(session.id);
          if (updated.mediaItemsSet) {
            if (pollRef.current) clearInterval(pollRef.current);
            pollRef.current = null;

            const items = await getMediaItems(session.id);
            setPickedItems(items);
            setPhase('picked');
          }
        } catch {
          // Keep polling
        }
      }, Math.max(interval, 3000));
    } catch (err: any) {
      setError(err.message);
      setPhase('connected');
    }
  }, []);

  const handleImport = useCallback(() => {
    const sources: RemoteImageSource[] = pickedItems
      .filter((item) => (item.mediaFile?.mimeType || item.mimeType || '').startsWith('image/'))
      .map((item) => {
        const baseUrl = item.mediaFile?.baseUrl || item.baseUrl;
        return {
          name: item.mediaFile?.filename || `google-photo-${item.id}.jpg`,
          mimeType: item.mediaFile?.mimeType || item.mimeType,
          load: (signal?: AbortSignal) => apiFetch(getProxyDownloadUrl(baseUrl), { signal }),
        };
      });
    if (!sources.length) {
      setImportError('Keine Bilder in der Auswahl (Videos werden nicht importiert).');
      return;
    }
    run(sources);
  }, [pickedItems, run, setImportError]);

  if (phase === 'loading') {
    return (
      <div style={{ padding: 'var(--spacing-xl)', textAlign: 'center', color: 'var(--color-text-muted)' }}>
        Lade...
      </div>
    );
  }

  if (phase === 'not-configured') {
    return (
      <div style={{ padding: 'var(--spacing-md)' }}>
        <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
          Google Photos ist nicht konfiguriert. Setze <code>GOOGLE_CLIENT_ID</code> und{' '}
          <code>GOOGLE_CLIENT_SECRET</code> als Umgebungsvariablen im Backend.
        </p>
      </div>
    );
  }

  if (phase === 'not-connected') {
    return (
      <div style={{ padding: 'var(--spacing-md)', textAlign: 'center' }}>
        <p style={{ color: 'var(--color-text-muted)', marginBottom: 'var(--spacing-md)', fontSize: '0.875rem' }}>
          Verbinde dich mit Google Photos, um Fotos zu importieren.
        </p>
        {error && (
          <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
            {error}
          </div>
        )}
        <button className="btn btn-primary" onClick={handleConnect}>
          Mit Google verbinden
        </button>
      </div>
    );
  }

  if (phase === 'picking') {
    return (
      <div style={{ padding: 'var(--spacing-xl)', textAlign: 'center' }}>
        <div style={{ marginBottom: 'var(--spacing-md)', fontSize: '1.5rem' }}>
          ⏳
        </div>
        <p style={{ fontWeight: 500, marginBottom: 'var(--spacing-sm)' }}>
          Wähle Fotos im Google Photos Picker...
        </p>
        <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
          Ein neuer Tab wurde geöffnet. Wähle dort deine Fotos aus und kehre hierher zurück.
        </p>
      </div>
    );
  }

  if (phase === 'picked') {
    return (
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-md)' }}>
          <button className="btn btn-secondary" disabled={importing} onClick={() => { setPhase('connected'); setPickedItems([]); }}>
            ← Zurück
          </button>
          <span style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
            {pickedItems.filter((i) => i.mimeType?.startsWith('image/')).length} Fotos ausgewählt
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
            <button className="btn btn-primary" onClick={handleImport} style={{ marginLeft: 'auto' }}>
              Importieren
            </button>
          )}
        </div>

        {(error || importError) && (
          <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
            {importError || error}
          </div>
        )}

        <div className="image-grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
          {pickedItems
            .filter((item) => item.mimeType?.startsWith('image/'))
            .slice(0, 24)
            .map((item) => (
              <div
                key={item.id}
                className="image-thumbnail"
                style={{
                  background: `url(${getProxyImageUrl(item.mediaFile?.baseUrl || item.baseUrl, 200, 200)}) center/cover`,
                }}
              />
            ))}
        </div>
      </div>
    );
  }

  // phase === 'connected'
  return (
    <div style={{ padding: 'var(--spacing-md)', textAlign: 'center' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--spacing-md)' }}>
        <span style={{ fontSize: '0.875rem', color: 'var(--color-success)', fontWeight: 500 }}>
          Verbunden mit Google Photos
        </span>
        <button className="btn btn-secondary" onClick={handleDisconnect} style={{ fontSize: '0.75rem' }}>
          Trennen
        </button>
      </div>

      {error && (
        <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
          {error}
        </div>
      )}

      <button className="btn btn-primary" onClick={handlePickPhotos} style={{ width: '100%' }}>
        Fotos auswählen
      </button>

      <p style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem', marginTop: 'var(--spacing-sm)' }}>
        Der Google Photos Picker öffnet sich in einem neuen Tab. Dort findest du unter „Alben“ auch deine
        Alben. Importiert werden die Originale.
      </p>
    </div>
  );
}
