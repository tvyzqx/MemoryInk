import { useState } from 'react';
import { useAppStore } from '../store';
import {
  calculateSpine,
  convertUnit,
  PAPER_STOCKS,
  PRINT_SERVICE_PRESETS,
  type PaperStock,
  type ColorProfile,
  type PdfXConformance,
} from '@memoryink/core';

export function ExportStep() {
  const { project, exportSettings, setExportSettings, setStep } = useAppStore();
  const [isExporting, setIsExporting] = useState(false);
  const [paperStock, setPaperStock] = useState<PaperStock>('115gsm');
  const [coverType, setCoverType] = useState<'softcover' | 'hardcover'>('softcover');

  if (!project) return null;

  const pageCount = project.pages.length;
  const bookWidthMm = convertUnit(project.size.width, project.size.unit, 'mm');
  const spine = calculateSpine(pageCount, bookWidthMm, paperStock, coverType);

  const handleExport = async () => {
    setIsExporting(true);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    alert('Export abgeschlossen! (Demo-Modus)');
    setIsExporting(false);
  };

  const applyPreset = (presetId: string) => {
    const preset = PRINT_SERVICE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setPaperStock(preset.paperStock);
    setCoverType(preset.coverType);
    setExportSettings({
      dpi: preset.dpi,
      colorProfile: preset.colorProfile as ColorProfile,
      pdfXConformance: preset.pdfXConformance as PdfXConformance,
      outputConditionIdentifier: preset.outputConditionIdentifier,
      format: preset.pdfXConformance === 'PDF/X-1a:2003'
        ? 'pdf-x1a'
        : preset.pdfXConformance === 'PDF/X-4:2010'
          ? 'pdf-x4'
          : 'pdf',
    });
  };

  return (
    <>
      <h2 style={{ marginBottom: 'var(--spacing-lg)' }}>PDF exportieren</h2>

      <div className="card" style={{ maxWidth: '500px', width: '100%' }}>

        {/* Druckerei-Preset */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Druckerei-Preset</label>
          <select
            defaultValue=""
            onChange={(e) => applyPreset(e.target.value)}
            style={{
              width: '100%',
              padding: 'var(--spacing-sm)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--color-border)',
            }}
          >
            <option value="">— Preset wählen (optional) —</option>
            {PRINT_SERVICE_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name} ({preset.country}) — {preset.notes}
              </option>
            ))}
          </select>
          <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: 'var(--spacing-xs)' }}>
            Wähle ein Preset, um Einstellungen automatisch anzupassen.
          </p>
        </div>

        {/* Exportziel */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Exportziel</label>
          <div style={{ display: 'flex', gap: 'var(--spacing-sm)' }}>
            {(['cover', 'content', 'all'] as const).map((target) => (
              <button
                key={target}
                className={`btn ${exportSettings.target === target ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setExportSettings({ target })}
              >
                {target === 'cover' ? 'Nur Cover' : target === 'content' ? 'Nur Inhalt' : 'Alles'}
              </button>
            ))}
          </div>
        </div>

        {/* Format */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Format</label>
          <div style={{ display: 'flex', gap: 'var(--spacing-sm)' }}>
            {([
              { label: 'PDF', format: 'pdf' as const, conformance: 'none' as PdfXConformance },
              { label: 'PDF/X-1a', format: 'pdf-x1a' as const, conformance: 'PDF/X-1a:2003' as PdfXConformance },
              { label: 'PDF/X-4', format: 'pdf-x4' as const, conformance: 'PDF/X-4:2010' as PdfXConformance },
            ]).map(({ label, format, conformance }) => (
              <button
                key={format}
                className={`btn ${exportSettings.format === format ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setExportSettings({ format, pdfXConformance: conformance })}
              >
                {label}
              </button>
            ))}
          </div>
          {exportSettings.format !== 'pdf' && (
            <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: 'var(--spacing-xs)' }}>
              {exportSettings.format === 'pdf-x1a'
                ? 'PDF/X-1a:2003: CMYK-only, eingebettete Fonts, OutputIntent – für ISO-konforme Druckereien'
                : 'PDF/X-4:2010: Unterstützt Transparenzen und ICC-Profile (PDF 1.6+)'}
            </p>
          )}
        </div>

        {/* Farbprofil */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Farbprofil</label>
          <div style={{ display: 'flex', gap: 'var(--spacing-sm)', flexWrap: 'wrap' }}>
            {(['sRGB', 'AdobeRGB', 'CMYK'] as const).map((profile) => (
              <button
                key={profile}
                className={`btn ${exportSettings.colorProfile === profile ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setExportSettings({ colorProfile: profile as ColorProfile })}
              >
                {profile}
              </button>
            ))}
          </div>
          {exportSettings.colorProfile === 'CMYK' && (
            <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: 'var(--spacing-xs)' }}>
              CMYK: sRGB → ISO Coated v2 (Fogra39). Empfohlen für professionellen Druck.
            </p>
          )}
        </div>

        {/* DPI */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Auflösung (DPI)</label>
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

        {/* Optionen */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Optionen</label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-sm)' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)' }}>
              <input
                type="checkbox"
                checked={exportSettings.includeCropMarks}
                onChange={(e) => setExportSettings({ includeCropMarks: e.target.checked })}
              />
              Schnittmarken einschließen
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)' }}>
              <input
                type="checkbox"
                checked={exportSettings.includeBleedMarks}
                onChange={(e) => setExportSettings({ includeBleedMarks: e.target.checked })}
              />
              Beschnittmarken einschließen
            </label>
          </div>
        </div>

        {/* Buchrücken-Berechnung */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Buchrücken-Berechnung</label>
          <div style={{ display: 'flex', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-sm)' }}>
            <div style={{ flex: 1 }}>
              <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', display: 'block', marginBottom: '0.25rem' }}>
                Papiersorte
              </label>
              <select
                value={paperStock}
                onChange={(e) => setPaperStock(e.target.value as PaperStock)}
                style={{
                  width: '100%',
                  padding: 'var(--spacing-sm)',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--color-border)',
                  fontSize: '0.8rem',
                }}
              >
                {Object.entries(PAPER_STOCKS).map(([key, { label }]) => (
                  <option key={key} value={key}>{label}</option>
                ))}
              </select>
            </div>
            <div style={{ flex: 1 }}>
              <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', display: 'block', marginBottom: '0.25rem' }}>
                Einband
              </label>
              <select
                value={coverType}
                onChange={(e) => setCoverType(e.target.value as 'softcover' | 'hardcover')}
                style={{
                  width: '100%',
                  padding: 'var(--spacing-sm)',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--color-border)',
                  fontSize: '0.8rem',
                }}
              >
                <option value="softcover">Softcover</option>
                <option value="hardcover">Hardcover</option>
              </select>
            </div>
          </div>

          <div
            style={{
              padding: 'var(--spacing-md)',
              background: 'var(--color-background)',
              borderRadius: 'var(--radius-md)',
              fontSize: '0.875rem',
            }}
          >
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.25rem' }}>
              <span style={{ color: 'var(--color-text-muted)' }}>Seiten:</span>
              <span style={{ fontWeight: 500 }}>{spine.pageCount}</span>
              <span style={{ color: 'var(--color-text-muted)' }}>Buchrückenbreite:</span>
              <span style={{ fontWeight: 500 }}>{spine.spineWidthMm} mm</span>
              <span style={{ color: 'var(--color-text-muted)' }}>Cover-Gesamtbreite:</span>
              <span style={{ fontWeight: 500 }}>{spine.totalCoverWidthMm} mm</span>
            </div>
          </div>
        </div>

        {/* Zusammenfassung */}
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
            <div>Größe: {project.size.width}×{project.size.height} {project.size.unit}</div>
            <div>Beschnitt: {project.bleed} mm</div>
            <div>Seiten: {project.pages.length + 1} (inkl. Cover)</div>
            <div>Farbprofil: {exportSettings.colorProfile}</div>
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
