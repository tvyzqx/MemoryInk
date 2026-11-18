import { pageBackground, type BookProject, type ImageSlotContent, type Page, type PageTemplate } from '@memoryink/core';

/**
 * Small, non-interactive rendering of a page: images and text placeholders
 * at their real positions, in the book's proportions.
 */
export function PageMiniature({
  page,
  template,
  project,
}: {
  page: Page;
  template: PageTemplate | undefined;
  project: BookProject;
}) {
  return (
    <div
      className="page-miniature"
      style={{
        aspectRatio: `${project.size.width} / ${project.size.height}`,
        ...(project.size.width >= project.size.height ? { width: '100%' } : { height: '100%' }),
        background: pageBackground(page, template),
      }}
      aria-hidden
    >
      {template?.slots.map((slot) => {
        const content = page.content.find((c) => c.slotId === slot.id);
        const base: React.CSSProperties = {
          position: 'absolute',
          left: `${slot.x}%`,
          top: `${slot.y}%`,
          width: `${slot.width}%`,
          height: `${slot.height}%`,
          transform: slot.rotation ? `rotate(${slot.rotation}deg)` : undefined,
        };
        if (slot.type === 'image') {
          const imageId = content?.type === 'image' ? (content as ImageSlotContent).imageId : '';
          const src = imageId ? project.images.find((i) => i.id === imageId)?.metadata.path : undefined;
          return (
            <div
              key={slot.id}
              style={{
                ...base,
                background: src ? `url("${src}") center/cover no-repeat` : 'var(--color-border)',
              }}
            />
          );
        }
        const hasText = content?.type === 'text' && content.text.trim().length > 0;
        return (
          <div key={slot.id} style={{ ...base, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div
              style={{
                width: hasText ? '70%' : '40%',
                height: '18%',
                minHeight: 2,
                maxHeight: 6,
                borderRadius: 1,
                background: hasText ? 'var(--color-text-muted)' : 'var(--color-border)',
              }}
            />
          </div>
        );
      })}
    </div>
  );
}
