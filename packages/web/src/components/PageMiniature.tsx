import { SlotImage } from './SlotImage';
import { MasterLayer } from './MasterLayer';
import { masterFor, pageBackground, sizeToMm, type BookProject, type ImageSlotContent, type Page, type PageTemplate } from '@memoryink/core';

/**
 * Small, non-interactive rendering of a page: images and text placeholders
 * at their real positions, in the book's proportions.
 */
export function PageMiniature({
  page,
  template,
  project,
  sizeMm,
  pageNumber,
}: {
  page: Page;
  template: PageTemplate | undefined;
  project: BookProject;
  /** Size the slots refer to (cover as one surface); default: the book page */
  sizeMm?: { width: number; height: number };
  /** Content page (1-based): shows its master page */
  pageNumber?: number;
}) {
  const master = pageNumber ? masterFor(project, pageNumber) : undefined;
  const pageMm = sizeMm ?? sizeToMm(project.size);
  return (
    <div
      className="page-miniature"
      style={{
        aspectRatio: `${pageMm.width} / ${pageMm.height}`,
        ...(pageMm.width >= pageMm.height ? { width: '100%' } : { height: '100%' }),
        background: pageBackground(page, template, master),
        containerType: master ? 'size' : undefined,
      }}
      aria-hidden
    >
      {master && pageNumber && <MasterLayer project={project} master={master} pageNumber={pageNumber} page={page} template={template} />}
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
          const ic = content?.type === 'image' ? (content as ImageSlotContent) : undefined;
          const src = ic?.imageId ? project.images.find((i) => i.id === ic.imageId)?.metadata.path : undefined;
          return (
            <div key={slot.id} style={{ ...base, overflow: 'hidden', background: src ? undefined : 'var(--color-border)' }}>
              {src && ic && (
                <SlotImage
                  src={src}
                  fit={ic.fit ?? slot.imageFit ?? 'cover'}
                  slotAspect={(slot.width * pageMm.width) / (slot.height * pageMm.height)}
                  zoom={ic.zoom}
                  panX={ic.panX}
                  panY={ic.panY}
                  cropX={ic.cropX}
                  cropY={ic.cropY}
                  rotation={ic.rotation}
                  flipX={ic.flipX}
                  filter={ic.filter}
                />
              )}
            </div>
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
