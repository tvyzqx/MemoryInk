import { useState, useMemo } from 'react';
import { generateBookLayout } from '@memoryink/layout-engine';
import { useAppStore, syncOwnTemplates } from '../store';
import { PageTemplatePreview } from './PageTemplatePreview';
import { autoLayoutCandidates, readExcludedAutoTemplates, writeExcludedAutoTemplates } from '../utils/auto-templates';

const CATEGORY_LABELS: Record<string, string> = {
  wedding: 'Hochzeit',
  travel: 'Reise',
  baby: 'Baby & Familie',
  portfolio: 'Portfolio',
  minimal: 'Minimalistisch',
  yearbook: 'Jahrbuch',
  cookbook: 'Kochbuch',
  birthday: 'Geburtstag',
  nature: 'Natur',
  sport: 'Sport',
  custom: 'Eigene',
};

export function TemplateStep() {
  const {
    bookTemplates,
    customBookTemplates,
    deleteCustomBookTemplate,
    openBookTemplateEditor,
    selectedBookTemplateId,
    setSelectedBookTemplateId,
    pageTemplates,
    customTemplates,
    project,
    setStep,
    importProgress,
    openTemplateEditor,
  } = useAppStore();
  const ownBookIds = useMemo(() => new Set(customBookTemplates.map((t) => t.id)), [customBookTemplates]);
  const selectedTemplate =
    bookTemplates.find((t) => t.id === (selectedBookTemplateId ?? project?.bookTemplateId)) ?? bookTemplates[0] ?? null;
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const ownCandidates = useMemo(() => autoLayoutCandidates(customTemplates), [customTemplates]);
  const [excluded, setExcluded] = useState<Set<string>>(readExcludedAutoTemplates);
  const ownSelected = ownCandidates.filter((t) => !excluded.has(t.id));

  const toggleOwn = (id: string) => {
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writeExcludedAutoTemplates(next);
      return next;
    });
  };

  // Collect unique categories
  const categories = useMemo(() => {
    const cats = new Set<string>();
    for (const t of bookTemplates) {
      if (t.category) cats.add(t.category);
    }
    return ['all', ...Array.from(cats).sort()];
  }, [bookTemplates]);

  const filteredTemplates = useMemo(
    () =>
      activeCategory === 'all'
        ? bookTemplates
        : bookTemplates.filter((t) => t.category === activeCategory),
    [bookTemplates, activeCategory]
  );

  const handleGenerateLayout = () => {
    if (!project || !selectedTemplate) return;

    const pageTemplateMap = new Map(pageTemplates.map((t) => [t.id, t]));
    const { cover, backCover, pages, usedImageIds } = generateBookLayout({
      images: project.images,
      bookTemplate: selectedTemplate,
      pageTemplates: pageTemplateMap,
      pageWidth: selectedTemplate.defaultSize.width,
      pageHeight: selectedTemplate.defaultSize.height,
      title: project.name,
      extraAutoTemplates: ownSelected,
    });
    const used = new Set(usedImageIds);

    useAppStore.setState((state) => ({
      project: state.project
        ? syncOwnTemplates({
            ...state.project,
            bookTemplateId: selectedTemplate.id,
            size: selectedTemplate.defaultSize,
            bleed: selectedTemplate.bleed,
            fonts: selectedTemplate.fonts ?? state.project.fonts,
            cover,
            backCover,
            pages,
            // a new layout starts with an empty tray „Zum Einsetzen“
            images: state.project.images.map(({ pending: _pending, ...img }) => ({ ...img, used: used.has(img.id) })),
            updatedAt: new Date(),
          })
        : null,
      selectedPageIndex: 0,
      activeSlotId: null,
      extraSlotIds: [],
    }));

    setStep('edit');
  };

  return (
    <div
      style={{
        gridColumn: '1 / -1',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        padding: 'var(--spacing-xl)',
        gap: 'var(--spacing-lg)',
      }}
    >
      <h2>Buch-Template auswählen</h2>

      {/* Category filter */}
      <div
        style={{
          display: 'flex',
          gap: 'var(--spacing-sm)',
          flexWrap: 'wrap',
          maxWidth: '1000px',
          width: '100%',
        }}
      >
        {categories.map((cat) => (
          <button
            key={cat}
            className={`btn ${activeCategory === cat ? 'btn-primary' : 'btn-secondary'}`}
            style={{ fontSize: '0.8rem', padding: '0.25rem 0.75rem' }}
            onClick={() => setActiveCategory(cat)}
          >
            {cat === 'all' ? 'Alle' : (CATEGORY_LABELS[cat] ?? cat)}
          </button>
        ))}
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
          gap: 'var(--spacing-lg)',
          maxWidth: '1000px',
          width: '100%',
        }}
      >
        {filteredTemplates.map((template) => (
          <div
            key={template.id}
            className={`card template-card ${selectedTemplate?.id === template.id ? 'selected' : ''} ${ownBookIds.has(template.id) ? 'template-card-own' : ''}`}
            onClick={() => setSelectedBookTemplateId(template.id)}
            data-testid={ownBookIds.has(template.id) ? 'own-book-template-card' : undefined}
            style={{
              cursor: 'pointer',
              aspectRatio: 'auto',
              padding: 'var(--spacing-lg)',
            }}
          >
            <h3 style={{ marginBottom: 'var(--spacing-sm)' }}>{template.name}</h3>
            <p
              style={{
                color: 'var(--color-text-muted)',
                fontSize: '0.875rem',
                marginBottom: 'var(--spacing-md)',
              }}
            >
              {template.description}
            </p>

            <div
              style={{
                display: 'flex',
                gap: 'var(--spacing-md)',
                fontSize: '0.75rem',
                color: 'var(--color-text-muted)',
              }}
            >
              <span>
                {template.defaultSize.width}x{template.defaultSize.height}
                {template.defaultSize.unit}
              </span>
              <span>·</span>
              <span>{template.pageSequence.length} Layouts</span>
            </div>

            {/* Page layout preview strip */}
            <div
              style={{
                display: 'flex',
                gap: '0.25rem',
                marginTop: 'var(--spacing-md)',
                overflowX: 'auto',
                paddingBottom: '2px',
              }}
            >
              {template.pageSequence.slice(0, 4).map((seq, i) => {
                const pt = pageTemplates.find((t) => t.id === seq.templateId);
                if (!pt) return null;
                return (
                  <PageTemplatePreview
                    key={`${i}-${seq.templateId}`}
                    template={pt}
                    width={64}
                    height={48}
                  />
                );
              })}
            </div>

            {template.colorScheme && (
              <div
                style={{
                  display: 'flex',
                  gap: '0.25rem',
                  marginTop: 'var(--spacing-sm)',
                }}
              >
                {Object.values(template.colorScheme).map((color, i) => (
                  <div
                    key={i}
                    style={{
                      width: '1.5rem',
                      height: '1.5rem',
                      borderRadius: '50%',
                      background: color,
                      border: '1px solid var(--color-border)',
                    }}
                  />
                ))}
              </div>
            )}

            <div className="template-card-actions" onClick={(e) => e.stopPropagation()}>
              {ownBookIds.has(template.id) ? (
                <>
                  <button className="btn btn-secondary" onClick={() => openBookTemplateEditor({ templateId: template.id })}>
                    Bearbeiten
                  </button>
                  <button
                    className="btn btn-secondary"
                    onClick={() => {
                      if (!window.confirm(`Buch-Template „${template.name}“ löschen?`)) return;
                      deleteCustomBookTemplate(template.id);
                      if (selectedTemplate?.id === template.id) setSelectedBookTemplateId(null);
                    }}
                  >
                    Löschen
                  </button>
                </>
              ) : (
                <button
                  className="btn btn-secondary"
                  title="Als eigenes Buch-Template bearbeiten (Kopie)"
                  onClick={() => openBookTemplateEditor({ templateId: template.id })}
                >
                  Anpassen
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {ownCandidates.length > 0 && (
        <section className="own-auto-templates" data-testid="own-auto-templates">
          <h3>Eigene Vorlagen mitverwenden ({ownSelected.length} von {ownCandidates.length})</h3>
          <p>Angehakte Vorlagen teilen sich die Bilder mit den automatischen Seiten des Buch-Templates.</p>
          <div className="own-auto-templates-list">
            {ownCandidates.map((t) => (
              <label key={t.id} className={`own-auto-template ${excluded.has(t.id) ? '' : 'selected'}`} title={t.name}>
                <input
                  type="checkbox"
                  checked={!excluded.has(t.id)}
                  onChange={() => toggleOwn(t.id)}
                  data-testid={`own-auto-${t.id}`}
                />
                <PageTemplatePreview template={t} width={64} height={48} />
                <span>{t.name}</span>
              </label>
            ))}
          </div>
        </section>
      )}

      <div style={{ display: 'flex', gap: 'var(--spacing-md)' }}>
        <button className="btn btn-secondary" onClick={() => setStep('import')}>
          ← Zurück
        </button>
        <button
          className="btn btn-secondary"
          onClick={() => openTemplateEditor()}
          title="Eigenes Seiten-Template visuell erstellen"
        >
          + Eigene Seitenvorlage
        </button>
        <button
          className="btn btn-secondary"
          onClick={() => openBookTemplateEditor()}
          title="Eigenes Buch-Template mit Titelseite und Seitenfolge anlegen"
        >
          + Eigenes Buch-Template
        </button>
        <button
          className="btn btn-primary"
          onClick={handleGenerateLayout}
          disabled={!selectedTemplate || importProgress !== null}
          title={importProgress ? 'Bitte warten, bis alle Bilder importiert sind' : undefined}
        >
          {importProgress
            ? `Bilder werden importiert (${importProgress.done}/${importProgress.total})…`
            : 'Layout generieren →'}
        </button>
      </div>

      <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
        {project?.images.length ?? 0} Bilder werden automatisch auf Seiten verteilt
      </p>
    </div>
  );
}
