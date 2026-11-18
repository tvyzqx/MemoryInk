import { useMemo } from 'react';
import {
  bookTemplatePageIds,
  conflictCopyBaseName,
  libraryConflicts,
  type BookTemplate,
  type PageTemplate,
} from '@memoryink/core';
import { useAppStore } from '../store';
import { PageTemplatePreview } from './PageTemplatePreview';

const backdropStyle = {
  position: 'fixed',
  inset: 0,
  background: 'rgba(0, 0, 0, 0.45)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 1000,
  padding: 'var(--spacing-md)',
} as const;

const rowStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 'var(--spacing-sm)',
  padding: 'var(--spacing-xs) 0',
  borderBottom: '1px solid var(--color-border)',
} as const;

const mutedStyle = { fontSize: '0.75rem', color: 'var(--color-text-muted)' } as const;

/** Number of own templates on this device and how many of them are conflict copies */
export function useTemplateLibraryCounts(): { templates: number; conflicts: number } {
  const pageTemplates = useAppStore((s) => s.customTemplates);
  const bookTemplates = useAppStore((s) => s.customBookTemplates);
  return useMemo(
    () => ({
      templates: pageTemplates.length + bookTemplates.length,
      conflicts: libraryConflicts({ pageTemplates, bookTemplates }).length,
    }),
    [pageTemplates, bookTemplates],
  );
}

/**
 * Own templates of the library (account area): list with edit and delete, and the conflict
 * copies the sync kept when two devices changed a template at the same time — the user keeps
 * one version, which then stays under the original id (projects and book templates use it).
 */
export function TemplateLibraryDialog({ onClose }: { onClose: () => void }) {
  const {
    customTemplates,
    customBookTemplates,
    pageTemplates: allPageTemplates,
    deleteCustomTemplate,
    deleteCustomBookTemplate,
    resolveTemplateConflict,
    openTemplateEditor,
    openBookTemplateEditor,
  } = useAppStore();
  const conflicts = useMemo(
    () => libraryConflicts({ pageTemplates: customTemplates, bookTemplates: customBookTemplates }),
    [customTemplates, customBookTemplates],
  );
  const pageName = (id: string) =>
    [...customTemplates, ...allPageTemplates].find((t) => t.id === id)?.name ?? id;
  const usedBy = (pageId: string) => customBookTemplates.filter((b) => bookTemplatePageIds(b).includes(pageId)).map((b) => b.name);

  const describeBook = (b: BookTemplate) =>
    `${b.defaultSize.width} × ${b.defaultSize.height} ${b.defaultSize.unit} · Titelseite „${pageName(b.coverTemplateId)}“` +
    (b.backCoverTemplateId ? ` · Rückseite „${pageName(b.backCoverTemplateId)}“` : '') +
    ` · ${b.pageSequence.length} Seitenlayout${b.pageSequence.length === 1 ? '' : 's'}`;

  const removePage = (t: PageTemplate) => {
    const books = usedBy(t.id);
    const note = books.length > 0 ? `\nSie wird von ${books.map((n) => `„${n}“`).join(', ')} verwendet.` : '';
    if (!window.confirm(`Seitenvorlage „${t.name}“ löschen? Projekte behalten ihre Kopie.${note}`)) return;
    deleteCustomTemplate(t.id);
  };
  const removeBook = (b: BookTemplate) => {
    if (!window.confirm(`Buch-Template „${b.name}“ löschen?`)) return;
    deleteCustomBookTemplate(b.id);
  };
  const edit = (kind: 'page' | 'book', id: string) => {
    onClose();
    if (kind === 'page') openTemplateEditor(id);
    else openBookTemplateEditor({ templateId: id });
  };

  return (
    <div style={backdropStyle} onClick={onClose}>
      <div
        className="card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="template-library-title"
        style={{ maxWidth: '640px', width: '100%', maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
        data-testid="template-library"
      >
        <h3 id="template-library-title" style={{ marginBottom: 'var(--spacing-sm)' }}>
          Eigene Vorlagen
        </h3>
        <p style={{ ...mutedStyle, marginBottom: 'var(--spacing-md)' }}>
          Die Bibliothek wird automatisch mit dem Konto abgeglichen. Löschen und Ändern gilt auf allen Geräten; Projekte
          behalten ihre Kopien.
        </p>

        {conflicts.length > 0 && (
          <section style={{ marginBottom: 'var(--spacing-md)' }} data-testid="template-conflicts">
            <h4 style={{ marginBottom: 'var(--spacing-xs)' }}>Auf zwei Geräten geändert</h4>
            <p style={{ ...mutedStyle, marginBottom: 'var(--spacing-sm)' }}>
              Welche Fassung soll bleiben? Die gewählte behält den Platz der Vorlage in Buch-Templates, die andere wird
              gelöscht.
            </p>
            {conflicts.map(({ kind, original, copy }) => (
              <div
                key={copy.id}
                className="card"
                style={{ padding: 'var(--spacing-sm)', marginBottom: 'var(--spacing-sm)' }}
                data-testid="template-conflict"
              >
                <div style={{ fontWeight: 600, marginBottom: 'var(--spacing-xs)' }}>
                  {kind === 'page' ? 'Seitenvorlage' : 'Buch-Template'} „{conflictCopyBaseName(copy.name)}“
                </div>
                {original ? (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--spacing-sm)' }}>
                    {(
                      [
                        { label: 'Fassung des anderen Geräts', template: original, keep: 'original' as const },
                        { label: 'Fassung dieses Geräts', template: copy, keep: 'copy' as const },
                      ] as const
                    ).map(({ label, template, keep }) => (
                      <div key={keep} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-xs)' }}>
                        <span style={mutedStyle}>{label}</span>
                        {kind === 'page' ? (
                          <PageTemplatePreview template={template as PageTemplate} width={160} height={120} />
                        ) : (
                          <span style={{ fontSize: '0.8125rem' }}>{describeBook(template as BookTemplate)}</span>
                        )}
                        <span style={{ fontSize: '0.8125rem' }}>{conflictCopyBaseName(template.name)}</span>
                        <button
                          className="btn btn-secondary"
                          onClick={() => resolveTemplateConflict(kind, copy.id, keep)}
                          data-testid={`conflict-keep-${keep}`}
                        >
                          Diese behalten
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)', flexWrap: 'wrap' }}>
                    <span style={{ ...mutedStyle, flex: 1 }}>
                      Die Fassung des anderen Geräts wurde inzwischen gelöscht; diese bleibt als eigene Vorlage.
                    </span>
                    <button
                      className="btn btn-secondary"
                      onClick={() => resolveTemplateConflict(kind, copy.id, 'copy')}
                      data-testid="conflict-keep-copy"
                    >
                      Behalten
                    </button>
                    <button
                      className="btn btn-secondary"
                      onClick={() => (kind === 'page' ? removePage(copy as PageTemplate) : removeBook(copy as BookTemplate))}
                    >
                      Löschen
                    </button>
                  </div>
                )}
              </div>
            ))}
          </section>
        )}

        <section style={{ marginBottom: 'var(--spacing-md)' }} data-testid="library-page-templates">
          <h4 style={{ marginBottom: 'var(--spacing-xs)' }}>Seitenvorlagen ({customTemplates.length})</h4>
          {customTemplates.length === 0 && <p style={mutedStyle}>Noch keine eigenen Seitenvorlagen.</p>}
          {customTemplates.map((t) => {
            const books = usedBy(t.id);
            return (
              <div key={t.id} style={rowStyle} data-testid="library-page-template">
                <PageTemplatePreview template={t} width={48} height={36} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: '0.875rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {t.name}
                  </div>
                  <div style={mutedStyle}>
                    {t.slots.length} Feld{t.slots.length === 1 ? '' : 'er'}
                    {books.length > 0 && ` · in ${books.length} Buch-Template${books.length === 1 ? '' : 's'}`}
                  </div>
                </div>
                <button className="btn btn-secondary" onClick={() => edit('page', t.id)}>
                  Bearbeiten
                </button>
                <button className="btn btn-secondary" onClick={() => removePage(t)} aria-label={`„${t.name}“ löschen`}>
                  Löschen
                </button>
              </div>
            );
          })}
        </section>

        <section data-testid="library-book-templates">
          <h4 style={{ marginBottom: 'var(--spacing-xs)' }}>Buch-Templates ({customBookTemplates.length})</h4>
          {customBookTemplates.length === 0 && <p style={mutedStyle}>Noch keine eigenen Buch-Templates.</p>}
          {customBookTemplates.map((b) => (
            <div key={b.id} style={rowStyle} data-testid="library-book-template">
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: '0.875rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {b.name}
                </div>
                <div style={mutedStyle}>{describeBook(b)}</div>
              </div>
              <button className="btn btn-secondary" onClick={() => edit('book', b.id)}>
                Bearbeiten
              </button>
              <button className="btn btn-secondary" onClick={() => removeBook(b)} aria-label={`„${b.name}“ löschen`}>
                Löschen
              </button>
            </div>
          ))}
        </section>

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 'var(--spacing-md)' }}>
          <button className="btn btn-primary" onClick={onClose}>
            Schließen
          </button>
        </div>
      </div>
    </div>
  );
}
