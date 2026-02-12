import { useAppStore } from '../store';

export function EditStep() {
  const { project, pageTemplates, selectedPageIndex, setSlotImage } = useAppStore();

  if (!project) return null;

  const currentPage =
    selectedPageIndex === 0
      ? project.cover
      : project.pages[selectedPageIndex - 1];

  const template = pageTemplates.find((t) => t.id === currentPage?.templateId);

  if (!currentPage || !template) return null;

  const handleDrop = (slotId: string) => (e: React.DragEvent) => {
    e.preventDefault();
    const imageId = e.dataTransfer.getData('imageId');
    if (imageId) {
      if (selectedPageIndex === 0) {
        // Handle cover separately if needed
      } else {
        setSlotImage(selectedPageIndex - 1, slotId, imageId);
      }
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  // Find images for slots
  const getSlotImage = (slotId: string) => {
    const content = currentPage.content.find((c) => c.slotId === slotId);
    if (content?.type !== 'image') return null;
    return project.images.find((img) => img.id === content.imageId);
  };

  return (
    <>
      <div style={{ marginBottom: 'var(--spacing-md)', textAlign: 'center' }}>
        <span style={{ color: 'var(--color-text-muted)' }}>
          {selectedPageIndex === 0
            ? 'Cover'
            : `Seite ${selectedPageIndex} von ${project.pages.length}`}
        </span>
        <span style={{ margin: '0 0.5rem', color: 'var(--color-text-muted)' }}>·</span>
        <span style={{ fontWeight: 500 }}>{template.name}</span>
      </div>

      <div
        className="page-preview"
        style={{
          position: 'relative',
          background: template.background ?? 'white',
        }}
      >
        {template.slots.map((slot) => {
          const image = slot.type === 'image' ? getSlotImage(slot.id) : null;
          const content = currentPage.content.find((c) => c.slotId === slot.id);

          return (
            <div
              key={slot.id}
              style={{
                position: 'absolute',
                left: `${slot.x}%`,
                top: `${slot.y}%`,
                width: `${slot.width}%`,
                height: `${slot.height}%`,
                background: image
                  ? `url(${image.metadata.path}) center/cover`
                  : 'var(--color-background)',
                border: '1px dashed var(--color-border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                overflow: 'hidden',
              }}
              onDrop={handleDrop(slot.id)}
              onDragOver={handleDragOver}
            >
              {!image && slot.type === 'image' && (
                <span
                  style={{
                    color: 'var(--color-text-muted)',
                    fontSize: '0.75rem',
                  }}
                >
                  Bild hierher ziehen
                </span>
              )}
              {slot.type === 'text' && (
                <span
                  style={{
                    color: content?.type === 'text' ? 'inherit' : 'var(--color-text-muted)',
                    fontSize: slot.textStyle?.fontSize ?? 12,
                    fontWeight: slot.textStyle?.fontWeight,
                    textAlign: slot.textStyle?.align ?? 'center',
                    padding: '0.5rem',
                  }}
                >
                  {content?.type === 'text' ? content.text : 'Text eingeben...'}
                </span>
              )}
            </div>
          );
        })}
      </div>

      <div
        style={{
          marginTop: 'var(--spacing-lg)',
          display: 'flex',
          gap: 'var(--spacing-md)',
        }}
      >
        <button
          className="btn btn-secondary"
          onClick={() => useAppStore.getState().setStep('template')}
        >
          ← Template ändern
        </button>
        <button
          className="btn btn-primary"
          onClick={() => useAppStore.getState().setStep('export')}
        >
          Exportieren →
        </button>
      </div>
    </>
  );
}
