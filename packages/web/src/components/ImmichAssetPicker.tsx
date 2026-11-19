import { useEffect, useState } from 'react';
import { fetchAssetForImport, type ImmichAsset } from '../api/immich';
import { progressLabel, type useRemoteImport } from '../hooks/useRemoteImport';
import { RemoteThumb, type ThumbnailCache } from './RemoteThumb';

export const inputStyle = {
  width: '100%',
  padding: 'var(--spacing-sm) var(--spacing-md)',
  borderRadius: 'var(--radius-md)',
  border: '1px solid var(--color-border)',
  fontSize: '0.875rem',
} as const;

const mutedStyle = { color: 'var(--color-text-muted)', fontSize: '0.875rem' } as const;
const errorStyle = { color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' } as const;

export type RemoteImport = ReturnType<typeof useRemoteImport>;

/**
 * Grid of found assets: all preselected, single ones can be deselected, then the originals are
 * imported (the project is named after `collectionName` unless the user typed a name).
 */
export function AssetPicker({
  title,
  groupLabel,
  collectionName,
  assets,
  loading,
  loadingText,
  emptyText,
  note,
  thumbs,
  remote,
  onBack,
  backLabel,
}: {
  title: string;
  groupLabel: string;
  collectionName: string;
  assets: ImmichAsset[];
  loading: boolean;
  loadingText: string;
  emptyText: string;
  note?: string;
  thumbs: ThumbnailCache;
  remote: RemoteImport;
  onBack?: () => void;
  backLabel?: string;
}) {
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const { run, cancel, progress, importing, error } = remote;

  useEffect(() => setChosen(new Set(assets.map((a) => a.id))), [assets]);

  const toggle = (id: string) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const handleImport = () => {
    const selected = assets.filter((a) => chosen.has(a.id));
    run(
      selected.map((asset) => ({
        name: asset.originalFileName || `${asset.id}.jpg`,
        mimeType: asset.originalMimeType,
        load: (signal?: AbortSignal) => fetchAssetForImport(asset, signal),
      })),
      collectionName,
    );
  };

  const count = chosen.size;
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-md)', flexWrap: 'wrap' }}>
        {onBack && (
          <button className="btn btn-secondary" disabled={importing} onClick={onBack}>
            {backLabel ?? '← Zurück'}
          </button>
        )}
        <span style={{ fontWeight: 500 }}>{title}</span>
        <span style={mutedStyle}>
          {count} von {assets.length} gewählt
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
          <button className="btn btn-primary" onClick={handleImport} disabled={!count || loading} style={{ marginLeft: 'auto' }}>
            {count === 1 ? '1 Bild importieren' : `${count} Bilder importieren`}
          </button>
        )}
      </div>

      {note && <p style={{ ...mutedStyle, marginBottom: 'var(--spacing-sm)' }}>{note}</p>}
      {error && <div style={errorStyle}>{error}</div>}

      {loading ? (
        <div style={{ textAlign: 'center', padding: 'var(--spacing-xl)', color: 'var(--color-text-muted)' }}>{loadingText}</div>
      ) : assets.length === 0 ? (
        <p style={{ ...mutedStyle, textAlign: 'center', padding: 'var(--spacing-lg)' }}>{emptyText}</p>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-sm)' }}>
            <button
              className="btn btn-secondary"
              style={{ fontSize: '0.75rem' }}
              disabled={importing}
              onClick={() => setChosen(new Set(assets.map((a) => a.id)))}
            >
              Alle auswählen
            </button>
            <button className="btn btn-secondary" style={{ fontSize: '0.75rem' }} disabled={importing} onClick={() => setChosen(new Set())}>
              Auswahl aufheben
            </button>
          </div>
          <div className="remote-grid" role="group" aria-label={groupLabel}>
            {assets.map((asset) => (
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
