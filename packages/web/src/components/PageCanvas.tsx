import { useAppStore } from '../store';
import { SlotView, SLOT_DRAG_TYPE, parseSlotDrag } from './SlotView';
import { PageGuides } from './PageGuides';
import {
  getPageAt,
  pageBackground,
  selectionToPageIndex,
  sizeToMm,
  effectiveMargins,
  gutterSide,
  marginViolation,
  type ImageSlotContent,
  type TextSlotContent,
} from '@memoryink/core';

interface PageCanvasProps {
  /** Editor selection value: 0 = cover, -1 = back cover, 1..n = content page */
  selection: number;
  /** In the spread view only the selected page owns the active slot / toolbar */
  selected: boolean;
  /** Rendered as part of a spread (size is controlled by the spread container) */
  inSpread?: boolean;
  /** Spread view: which side of the spread this page is on */
  side?: 'left' | 'right';
}

/**
 * One page of the book, true to print scale: its slots, drag & drop target and
 * the optional print guides. Used alone or twice side by side (spread view).
 */
export function PageCanvas({ selection, selected, inSpread = false, side }: PageCanvasProps) {
  const project = useAppStore((s) => s.project);
  const pageTemplates = useAppStore((s) => s.pageTemplates);
  const showGuides = useAppStore((s) => s.showGuides);
  const exportSettings = useAppStore((s) => s.exportSettings);
  const setSlotImage = useAppStore((s) => s.setSlotImage);
  const moveSlotImage = useAppStore((s) => s.moveSlotImage);
  const setActiveSlotId = useAppStore((s) => s.setActiveSlotId);
  const setSelectedPageIndex = useAppStore((s) => s.setSelectedPageIndex);

  if (!project) return null;
  const pageIndex = selectionToPageIndex(selection);
  const page = getPageAt(project, pageIndex);
  const template = pageTemplates.find((t) => t.id === page?.templateId);
  if (!page || !template) return null;

  const pageMm = sizeToMm(project.size);
  const margins = effectiveMargins(project, exportSettings);
  // content pages: page 1 is a right-hand page, bound on the left
  const inner = selection > 0 ? gutterSide(selection) : null;

  const selectThisPage = () => {
    if (!selected) {
      setSelectedPageIndex(selection);
      setActiveSlotId(null);
    }
  };

  const handleDrop = (slotId: string) => (e: React.DragEvent) => {
    e.preventDefault();
    const fromSlot = parseSlotDrag(e.dataTransfer.getData(SLOT_DRAG_TYPE));
    if (fromSlot) {
      const target = template.slots.find((sl) => sl.id === slotId);
      if (target?.type === 'image') {
        moveSlotImage(fromSlot, { pageIndex, slotId });
        selectThisPage();
        setActiveSlotId(slotId);
      }
      return;
    }
    const imageId = e.dataTransfer.getData('imageId');
    if (imageId) {
      setSlotImage(pageIndex, slotId, imageId);
      selectThisPage();
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const getSlotImage = (slotId: string) => {
    const content = page.content.find((c) => c.slotId === slotId);
    if (content?.type !== 'image') return null;
    return project.images.find((img) => img.id === (content as ImageSlotContent).imageId) ?? null;
  };

  return (
    <div
      className={`page-preview${inSpread ? ' page-preview-in-spread' : ''}${inSpread && selected ? ' page-preview-selected' : ''}`}
      data-testid={selected ? 'page-preview' : 'page-preview-facing'}
      data-selection={selection}
      style={{
        position: 'relative',
        background: pageBackground(page, template),
        // true page proportions; container queries scale text to print size
        aspectRatio: `${project.size.width} / ${project.size.height}`,
        containerType: 'inline-size',
        maxWidth:
          !inSpread && project.size.height > project.size.width
            ? `calc(600px * ${project.size.width / project.size.height})`
            : undefined,
      }}
      onClick={() => {
        selectThisPage();
        setActiveSlotId(null);
      }}
    >
      {template.slots.map((slot) => {
        const image = slot.type === 'image' ? getSlotImage(slot.id) : null;
        const content = page.content.find((c) => c.slotId === slot.id);

        return (
          <SlotView
            key={slot.id}
            slot={slot}
            image={image}
            content={content}
            pageIndex={pageIndex}
            pageSelected={selected}
            onSelectPage={selectThisPage}
            onDrop={handleDrop(slot.id)}
            onDragOver={handleDragOver}
            unsafe={
              showGuides &&
              slot.type === 'text' &&
              content?.type === 'text' &&
              !!(content as TextSlotContent).text.trim()
                ? (marginViolation(
                    {
                      x: (slot.x / 100) * pageMm.width,
                      y: (slot.y / 100) * pageMm.height,
                      width: (slot.width / 100) * pageMm.width,
                      height: (slot.height / 100) * pageMm.height,
                    },
                    pageMm.width,
                    pageMm.height,
                    margins,
                    inner,
                  ) ?? undefined)
                : undefined
            }
            margins={margins}
          />
        );
      })}
      {showGuides && (
        <PageGuides
          pageIndex={pageIndex}
          widthMm={pageMm.width}
          heightMm={pageMm.height}
          bleed={project.bleed}
          innerSide={inSpread && side ? (side === 'left' ? 'right' : 'left') : undefined}
          edgeMm={margins.edge}
          gutter={inner ? { side: inner, mm: margins.gutter } : undefined}
        />
      )}
    </div>
  );
}
