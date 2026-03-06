import { useState, useCallback, useRef } from 'react';
import type { PageTemplate } from '@memoryink/core';

// ============================================
// Template Sharing: Export & Import
// ============================================

interface TemplateShareProps {
  /** Called when a template is imported */
  onImport: (template: PageTemplate) => void;
  /** Currently exported template JSON (if any) */
  exportedJson?: string;
}

function isValidPageTemplate(obj: unknown): obj is PageTemplate {
  if (!obj || typeof obj !== 'object') return false;
  const t = obj as Record<string, unknown>;
  return (
    typeof t.id === 'string' &&
    typeof t.name === 'string' &&
    Array.isArray(t.slots)
  );
}

export function TemplateShare({ onImport, exportedJson }: TemplateShareProps) {
  const [mode, setMode] = useState<'idle' | 'export' | 'import'>('idle');
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleCopy = useCallback(async () => {
    if (!exportedJson) return;
    await navigator.clipboard.writeText(exportedJson);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [exportedJson]);

  const handleDownload = useCallback(() => {
    if (!exportedJson) return;
    const blob = new Blob([exportedJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'template.json';
    a.click();
    URL.revokeObjectURL(url);
  }, [exportedJson]);

  const handleImportText = useCallback(() => {
    setImportError('');
    try {
      const parsed = JSON.parse(importText.trim());
      if (!isValidPageTemplate(parsed)) {
        setImportError('Ungültiges Template-Format. Benötigt: id, name, slots[].');
        return;
      }
      onImport(parsed);
      setImportText('');
      setMode('idle');
    } catch {
      setImportError('Ungültiges JSON.');
    }
  }, [importText, onImport]);

  const handleFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        const text = ev.target?.result as string;
        try {
          const parsed = JSON.parse(text);
          if (!isValidPageTemplate(parsed)) {
            setImportError('Ungültiges Template-Format.');
            return;
          }
          onImport(parsed);
          setMode('idle');
        } catch {
          setImportError('Datei konnte nicht gelesen werden.');
        }
      };
      reader.readAsText(file);
      // Reset file input
      if (fileRef.current) fileRef.current.value = '';
    },
    [onImport]
  );

  if (mode === 'export' && exportedJson) {
    return (
      <div
        style={{
          border: '1px solid var(--color-border)',
          borderRadius: 'var(--radius-md)',
          padding: 'var(--spacing-md)',
          marginTop: 'var(--spacing-md)',
        }}
      >
        <div className="section-title">Template exportieren</div>
        <textarea
          readOnly
          value={exportedJson}
          rows={6}
          style={{
            width: '100%',
            fontFamily: 'monospace',
            fontSize: '0.75rem',
            resize: 'vertical',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-sm)',
            padding: 'var(--spacing-sm)',
            background: 'var(--color-background)',
            color: 'var(--color-text)',
          }}
        />
        <div style={{ display: 'flex', gap: 'var(--spacing-sm)', marginTop: 'var(--spacing-sm)' }}>
          <button className="btn btn-primary" onClick={handleCopy} style={{ flex: 1 }}>
            {copied ? 'Kopiert!' : 'JSON kopieren'}
          </button>
          <button className="btn btn-secondary" onClick={handleDownload}>
            Download
          </button>
          <button className="btn btn-secondary" onClick={() => setMode('idle')}>
            ✕
          </button>
        </div>
      </div>
    );
  }

  if (mode === 'import') {
    return (
      <div
        style={{
          border: '1px solid var(--color-border)',
          borderRadius: 'var(--radius-md)',
          padding: 'var(--spacing-md)',
          marginTop: 'var(--spacing-md)',
        }}
      >
        <div className="section-title">Template importieren</div>

        {/* File upload */}
        <div style={{ marginBottom: 'var(--spacing-sm)' }}>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            onChange={handleFileChange}
            style={{ fontSize: '0.875rem' }}
          />
        </div>

        <div style={{ textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '0.75rem', marginBottom: 'var(--spacing-sm)' }}>
          — oder JSON einfügen —
        </div>

        <textarea
          value={importText}
          onChange={(e) => setImportText(e.target.value)}
          rows={5}
          placeholder='{"id": "my-template", "name": "Mein Template", "slots": [...]}'
          style={{
            width: '100%',
            fontFamily: 'monospace',
            fontSize: '0.75rem',
            resize: 'vertical',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-sm)',
            padding: 'var(--spacing-sm)',
            background: 'var(--color-background)',
            color: 'var(--color-text)',
          }}
        />

        {importError && (
          <p style={{ color: 'var(--color-danger)', fontSize: '0.75rem', marginTop: '0.25rem' }}>
            {importError}
          </p>
        )}

        <div style={{ display: 'flex', gap: 'var(--spacing-sm)', marginTop: 'var(--spacing-sm)' }}>
          <button
            className="btn btn-primary"
            onClick={handleImportText}
            disabled={!importText.trim()}
            style={{ flex: 1 }}
          >
            Template importieren
          </button>
          <button className="btn btn-secondary" onClick={() => { setMode('idle'); setImportError(''); }}>
            Abbrechen
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', gap: 'var(--spacing-sm)', marginTop: 'var(--spacing-sm)' }}>
      {exportedJson && (
        <button
          className="btn btn-secondary"
          style={{ fontSize: '0.8rem' }}
          onClick={() => setMode('export')}
          title="Template als JSON exportieren"
        >
          ↑ Exportieren
        </button>
      )}
      <button
        className="btn btn-secondary"
        style={{ fontSize: '0.8rem' }}
        onClick={() => { setMode('import'); setImportError(''); }}
        title="Template-JSON importieren"
      >
        ↓ Importieren
      </button>
    </div>
  );
}
