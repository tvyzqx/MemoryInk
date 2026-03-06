import { useState, useEffect, useCallback } from 'react';
import { useAppStore } from '../store';
import type { ProjectImage, ImageMetadata } from '@memoryink/core';
import { generateId } from '@memoryink/core';

// ============================================
// Dropbox Chooser API types
// ============================================

interface DropboxFile {
  id: string;
  name: string;
  link: string;
  bytes: number;
  icon: string;
  thumbnailLink?: string;
  isDir: boolean;
}

declare global {
  interface Window {
    Dropbox?: {
      choose: (options: {
        success: (files: DropboxFile[]) => void;
        cancel?: () => void;
        linkType?: 'preview' | 'direct';
        multiselect?: boolean;
        extensions?: string[];
        folderselect?: boolean;
        sizeLimit?: number;
      }) => void;
    };
  }
}

// ============================================
// Dropbox SDK loader
// ============================================

let sdkLoaded = false;
let sdkLoading = false;
const sdkCallbacks: Array<() => void> = [];

function loadDropboxSdk(appKey: string): Promise<void> {
  if (sdkLoaded) return Promise.resolve();
  return new Promise((resolve) => {
    sdkCallbacks.push(resolve);
    if (sdkLoading) return;
    sdkLoading = true;

    const script = document.createElement('script');
    script.id = 'dropboxjs';
    script.setAttribute('data-app-key', appKey);
    script.src = 'https://www.dropbox.com/static/api/2/dropins.js';
    script.onload = () => {
      sdkLoaded = true;
      sdkLoading = false;
      sdkCallbacks.forEach((cb) => cb());
      sdkCallbacks.length = 0;
    };
    document.head.appendChild(script);
  });
}

// ============================================
// Component
// ============================================

interface Props {
  onImported: () => void;
}

type Phase = 'loading' | 'not-configured' | 'ready' | 'picking' | 'picked';

const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.tiff', '.tif'];

export function DropboxImport({ onImported }: Props) {
  const { project, addImages, bookTemplates, createProject } = useAppStore();
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  const [pickedFiles, setPickedFiles] = useState<DropboxFile[]>([]);
  const [importing, setImporting] = useState(false);

  const appKey = import.meta.env.VITE_DROPBOX_APP_KEY as string | undefined;

  useEffect(() => {
    if (!appKey) {
      setPhase('not-configured');
      return;
    }
    loadDropboxSdk(appKey).then(() => setPhase('ready'));
  }, [appKey]);

  const handleChoose = useCallback(() => {
    if (!window.Dropbox) return;
    setError('');
    setPhase('picking');

    window.Dropbox.choose({
      success: (files) => {
        const images = files.filter(
          (f) => !f.isDir && IMAGE_EXTENSIONS.some((ext) => f.name.toLowerCase().endsWith(ext))
        );
        setPickedFiles(images);
        setPhase(images.length > 0 ? 'picked' : 'ready');
        if (images.length === 0) {
          setError('Keine unterstützten Bilddateien ausgewählt.');
        }
      },
      cancel: () => setPhase('ready'),
      linkType: 'direct',
      multiselect: true,
      extensions: IMAGE_EXTENSIONS,
    });
  }, []);

  const handleImport = useCallback(async () => {
    if (!pickedFiles.length) return;
    setImporting(true);
    setError('');

    if (!project && bookTemplates.length > 0) {
      const firstTemplate = bookTemplates[0];
      if (firstTemplate) {
        createProject('Mein Fotobuch', firstTemplate);
      }
    }

    try {
      const images: ProjectImage[] = pickedFiles.map((file) => {
        const metadata: ImageMetadata = {
          filename: file.name,
          // Dropbox direct links work as image src URLs
          path: file.link,
          width: 0,
          height: 0,
          fileSize: file.bytes,
          mimeType: guessMimeType(file.name),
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
  }, [pickedFiles, project, bookTemplates, createProject, addImages, onImported]);

  // ── Render ───────────────────────────────────────────────────────────────

  if (phase === 'loading') {
    return (
      <div style={{ padding: 'var(--spacing-xl)', textAlign: 'center', color: 'var(--color-text-muted)' }}>
        Lade Dropbox SDK...
      </div>
    );
  }

  if (phase === 'not-configured') {
    return (
      <div style={{ padding: 'var(--spacing-md)' }}>
        <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
          Dropbox ist nicht konfiguriert. Setze die Umgebungsvariable{' '}
          <code>VITE_DROPBOX_APP_KEY</code> mit deinem Dropbox App-Schlüssel.
        </p>
        <p style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem', marginTop: 'var(--spacing-sm)' }}>
          App-Schlüssel erhältst du unter{' '}
          <a href="https://www.dropbox.com/developers/apps" target="_blank" rel="noopener noreferrer">
            dropbox.com/developers/apps
          </a>
          .
        </p>
      </div>
    );
  }

  if (phase === 'picking') {
    return (
      <div style={{ padding: 'var(--spacing-xl)', textAlign: 'center' }}>
        <div style={{ marginBottom: 'var(--spacing-md)', fontSize: '1.5rem' }}>⏳</div>
        <p style={{ fontWeight: 500 }}>Dropbox Picker geöffnet...</p>
        <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem', marginTop: 'var(--spacing-sm)' }}>
          Wähle Bilder im Popup-Fenster aus.
        </p>
      </div>
    );
  }

  if (phase === 'picked') {
    return (
      <div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--spacing-sm)',
            marginBottom: 'var(--spacing-md)',
          }}
        >
          <button
            className="btn btn-secondary"
            onClick={() => { setPickedFiles([]); setPhase('ready'); }}
          >
            ← Zurück
          </button>
          <span style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
            {pickedFiles.length} Bilder ausgewählt
          </span>
          <button
            className="btn btn-primary"
            onClick={handleImport}
            disabled={importing}
            style={{ marginLeft: 'auto' }}
          >
            {importing ? 'Importiere...' : 'Importieren'}
          </button>
        </div>

        {error && (
          <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
            {error}
          </div>
        )}

        <div className="image-grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
          {pickedFiles.slice(0, 24).map((file) => (
            <div
              key={file.id}
              className="image-thumbnail"
              style={
                file.thumbnailLink
                  ? { background: `url(${file.thumbnailLink}) center/cover` }
                  : { background: 'var(--color-surface)', display: 'flex', alignItems: 'center', justifyContent: 'center' }
              }
              title={file.name}
            >
              {!file.thumbnailLink && (
                <span style={{ fontSize: '1.5rem' }}>📷</span>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  // phase === 'ready'
  return (
    <div style={{ padding: 'var(--spacing-md)', textAlign: 'center' }}>
      {error && (
        <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
          {error}
        </div>
      )}
      <button className="btn btn-primary" onClick={handleChoose} style={{ width: '100%' }}>
        Bilder von Dropbox auswählen
      </button>
      <p style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem', marginTop: 'var(--spacing-sm)' }}>
        Der Dropbox Chooser öffnet sich in einem Popup-Fenster.
      </p>
    </div>
  );
}

function guessMimeType(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    heic: 'image/heic',
    heif: 'image/heif',
    tiff: 'image/tiff',
    tif: 'image/tiff',
  };
  return map[ext] ?? 'image/jpeg';
}
