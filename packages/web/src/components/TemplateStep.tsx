import { useState, useMemo } from 'react';
import { useAppStore } from '../store';
import type { BookTemplate } from '@memoryink/core';
import { PageTemplatePreview } from './PageTemplatePreview';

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
};

export function TemplateStep() {
  const { bookTemplates, pageTemplates, project, setStep } = useAppStore();
  const [selectedTemplate, setSelectedTemplate] = useState<BookTemplate | null>(
    bookTemplates[0] ?? null
  );
  const [activeCategory, setActiveCategory] = useState<string>('all');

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

    // In real implementation, this would call the layout engine
    // For now, we'll create pages based on the template's page sequence
    const { pageSequence } = selectedTemplate;

    // This is a simplified version - real implementation would use layout-engine
    const imagesToPlace = [...project.images];
    const pages: typeof project.pages = [];

    for (const seq of pageSequence) {
      const template = pageTemplates.find((t) => t.id === seq.templateId);
      if (!template) continue;

      const repeat =
        seq.repeat === 'once'
          ? 1
          : seq.repeat === 'auto'
            ? Math.ceil(imagesToPlace.length / template.slots.filter((s) => s.type === 'image').length)
            : seq.repeat;

      for (let i = 0; i < repeat && imagesToPlace.length > 0; i++) {
        const imageSlots = template.slots.filter((s) => s.type === 'image');
        const content = imageSlots
          .map((slot) => {
            const img = imagesToPlace.shift();
            if (!img) return null;
            return {
              slotId: slot.id,
              type: 'image' as const,
              imageId: img.id,
              panX: 0.5,
              panY: 0.5,
              zoom: 1,
            };
          })
          .filter(Boolean) as typeof project.pages[number]['content'];

        if (content.length > 0) {
          pages.push({
            id: `page-${pages.length}`,
            templateId: template.id,
            content,
          });
        }
      }
    }

    // Update project with generated pages
    useAppStore.setState((state) => ({
      project: state.project
        ? {
            ...state.project,
            bookTemplateId: selectedTemplate.id,
            size: selectedTemplate.defaultSize,
            bleed: selectedTemplate.bleed,
            pages,
            images: state.project.images.map((img) => ({
              ...img,
              used: pages.some((p) =>
                p.content.some((c) => c.type === 'image' && c.imageId === img.id)
              ),
            })),
          }
        : null,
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
            className={`card template-card ${selectedTemplate?.id === template.id ? 'selected' : ''}`}
            onClick={() => setSelectedTemplate(template)}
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
              {template.pageSequence.slice(0, 4).map((seq) => {
                const pt = pageTemplates.find((t) => t.id === seq.templateId);
                if (!pt) return null;
                return (
                  <PageTemplatePreview
                    key={seq.templateId}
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
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 'var(--spacing-md)' }}>
        <button className="btn btn-secondary" onClick={() => setStep('import')}>
          ← Zurück
        </button>
        <button
          className="btn btn-secondary"
          onClick={() => setStep('template-editor')}
          title="Eigenes Seiten-Template visuell erstellen"
        >
          + Eigenes Template
        </button>
        <button
          className="btn btn-primary"
          onClick={handleGenerateLayout}
          disabled={!selectedTemplate}
        >
          Layout generieren →
        </button>
      </div>

      <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
        {project?.images.length ?? 0} Bilder werden automatisch auf Seiten verteilt
      </p>
    </div>
  );
}
