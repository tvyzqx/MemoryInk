import { useState } from 'react';
import { useAppStore } from '../store';

export function ExportStep() {
  const { project, exportSettings, setExportSettings, setStep } = useAppStore();
  const [isExporting, setIsExporting] = useState(false);

  if (!project) return null;

  const handleExport = async () => {
    setIsExporting(true);

    // In real implementation, this would call the PDF exporter
    // For now, we simulate export
    await new Promise((resolve) => setTimeout(resolve, 2000));

    alert('Export abgeschlossen! (Demo-Modus)');
    setIsExporting(false);
  };

  return (
    <>
      <h2 style={{ marginBottom: 'var(--spacing-lg)' }}>PDF exportieren</h2>

      <div className="card" style={{ maxWidth: '500px', width: '100%' }}>
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Exportziel</label>
          <div style={{ display: 'flex', gap: 'var(--spacing-sm)' }}>
            {(['cover', 'content', 'all'] as const).map((target) => (
              <button
                key={target}
                className={`btn ${exportSettings.target === target ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setExportSettings({ target })}
              >
                {target === 'cover'
                  ? 'Nur Cover'
                  : target === 'content'
                    ? 'Nur Inhalt'
                    : 'Alles'}
              </button>
            ))}
          </div>
        </div>

        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Format</label>
          <div style={{ display: 'flex', gap: 'var(--spacing-sm)' }}>
            {(['pdf', 'pdf-x1a', 'pdf-x4'] as const).map((format) => (
              <button
                key={format}
                className={`btn ${exportSettings.format === format ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setExportSettings({ format })}
              >
                {format === 'pdf'
                  ? 'Standard PDF'
                  : format === 'pdf-x1a'
                    ? 'PDF/X-1a'
                    : 'PDF/X-4'}
              </button>
            ))}
          </div>
        </div>

        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Auflösung</label>
          <select
            value={exportSettings.dpi}
            onChange={(e) => setExportSettings({ dpi: Number(e.target.value) })}
            style={{
              width: '100%',
              padding: 'var(--spacing-sm)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--color-border)',
            }}
          >
            <option value={150}>150 DPI (Vorschau)</option>
            <option value={300}>300 DPI (Druck)</option>
            <option value={600}>600 DPI (Hohe Qualität)</option>
          </select>
        </div>

        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Optionen</label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-sm)' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)' }}>
              <input
                type="checkbox"
                checked={exportSettings.includeCropMarks}
                onChange={(e) =>
                  setExportSettings({ includeCropMarks: e.target.checked })
                }
              />
              Schnittmarken einschließen
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)' }}>
              <input
                type="checkbox"
                checked={exportSettings.includeBleedMarks}
                onChange={(e) =>
                  setExportSettings({ includeBleedMarks: e.target.checked })
                }
              />
              Beschnittmarken einschließen
            </label>
          </div>
        </div>

        <div
          style={{
            padding: 'var(--spacing-md)',
            background: 'var(--color-background)',
            borderRadius: 'var(--radius-md)',
            marginBottom: 'var(--spacing-lg)',
          }}
        >
          <div className="section-title">Zusammenfassung</div>
          <div style={{ fontSize: '0.875rem' }}>
            <div>Projektname: {project.name}</div>
            <div>
              Größe: {project.size.width}x{project.size.height}
              {project.size.unit}
            </div>
            <div>Beschnitt: {project.bleed}mm</div>
            <div>Seiten: {project.pages.length + 1} (inkl. Cover)</div>
            <div>Bilder verwendet: {project.images.filter((i) => i.used).length}</div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 'var(--spacing-md)' }}>
          <button className="btn btn-secondary" onClick={() => setStep('edit')}>
            ← Zurück
          </button>
          <button
            className="btn btn-primary"
            onClick={handleExport}
            disabled={isExporting}
            style={{ flex: 1 }}
          >
            {isExporting ? 'Exportiere...' : 'PDF exportieren'}
          </button>
        </div>
      </div>
    </>
  );
}
