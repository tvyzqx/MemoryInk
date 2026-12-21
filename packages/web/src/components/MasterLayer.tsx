import { effectiveMargins, masterImageOpacity, masterTexts, sizeToMm, type BookProject, type MasterPage, type Page, type PageTemplate } from '@memoryink/core';
import { useAppStore } from '../store';
import { SlotImage } from './SlotImage';
import { printTextCss } from './slotText';

/**
 * What the master page adds below the page's own content: background image, page number and book
 * title — the same positions as in the PDF. The parent is a positioned size container.
 */
export function MasterLayer({
  project,
  master,
  pageNumber,
  page,
  template,
}: {
  project: BookProject;
  master: MasterPage;
  /** Content page (1-based) */
  pageNumber: number;
  page?: Page;
  template?: PageTemplate;
}) {
  const exportSettings = useAppStore((s) => s.exportSettings);
  const { width, height } = sizeToMm(project.size);
  const src = project.images.find((i) => i.id === master.backgroundImageId)?.metadata.path;
  const texts = masterTexts({
    project,
    master,
    pageNumber,
    page,
    template,
    widthMm: width,
    heightMm: height,
    margins: effectiveMargins(project, exportSettings),
  });
  return (
    <div className="master-layer" data-testid="master-layer" aria-hidden="true">
      {src && (
        <div className="master-image" data-testid="master-image" style={{ opacity: masterImageOpacity(master) }}>
          <SlotImage src={src} fit="cover" slotAspect={width / height} />
        </div>
      )}
      {texts.map((t) => (
        <div
          key={t.kind}
          data-testid={`master-${t.kind}`}
          style={{ position: 'absolute', left: `${t.x}%`, top: `${t.y}%`, width: `${t.width}%`, height: `${t.height}%`, overflow: 'hidden' }}
        >
          <div
            style={printTextCss(
              {
                fontFamily: t.style.fontFamily,
                fontSize: t.style.fontSize!,
                fontWeight: undefined,
                fontStyle: undefined,
                color: t.style.color,
                align: t.style.align!,
                verticalAlign: t.style.verticalAlign!,
                lineHeight: t.style.lineHeight!,
              },
              width,
            )}
          >
            {t.text}
          </div>
        </div>
      ))}
    </div>
  );
}
