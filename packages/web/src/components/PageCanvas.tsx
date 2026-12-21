import { useAppStore } from '../store';
import { SlotView, SLOT_DRAG_TYPE, pagePoint, parseSlotDrag } from './SlotView';
import { PageGuides } from './PageGuides';
import { MasterLayer } from './MasterLayer';
import { coverGuideInfo } from '../utils/cover-guides';
import {
  getPageAt,
  masterFor,
  pageBackground,
  selectionToPageIndex,
  sizeToMm,
  effectiveMargins,
  coverGeometryFor,
  coverSpecFor,
  presetFor,
  COVER_PAGE_INDEX,
  BACK_COVER_PAGE_INDEX,
  firstPageSide,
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
  /** Size set by the container (phone editor), no desktop maximum width */
  fill?: boolean;
}

/**
 * One page of the book, true to print scale: its slots, drag & drop target and
 * the optional print guides. Used alone or twice side by side (spread view).
 */
export function PageCanvas({ selection, selected, inSpread = false, side, fill = false }: PageCanvasProps) {
  const project = useAppStore((s) => s.project);
  const pageTemplates = useAppStore((s) => s.pageTemplates);
  const showGuides = useAppStore((s) => s.showGuides);
  const exportSettings = useAppStore((s) => s.exportSettings);
  const dropPhoto = useAppStore((s) => s.dropPhoto);
  const setActiveSlotId = useAppStore((s) => s.setActiveSlotId);
  const setSelectedPageIndex = useAppStore((s) => s.setSelectedPageIndex);

  if (!project) return null;
  const pageIndex = selectionToPageIndex(selection);
  const page = getPageAt(project, pageIndex);
  const template = pageTemplates.find((t) => t.id === page?.templateId);
  if (!page || !template) return null;

  const margins = effectiveMargins(project, exportSettings);
  // Cover and back cover: the panel as printed (hardcover boards can be larger than the page)
  // with the wrap/bleed of the cover spread — the same geometry as the export
  const isCover = pageIndex === COVER_PAGE_INDEX || pageIndex === BACK_COVER_PAGE_INDEX;
  const coverGeo = isCover ? coverGeometryFor(project, exportSettings) : null;
  const coverSpec = isCover ? coverSpecFor(exportSettings, presetFor(exportSettings)) : null;
  // cover as one surface: back panel | spine | front panel on one canvas
  const surface = pageIndex === COVER_PAGE_INDEX && project.coverSpread === true && coverGeo ? coverGeo : null;
  const pageMm = surface
    ? { width: surface.trimWidth, height: surface.trimHeight }
    : coverGeo
      ? { width: coverGeo.frontPanel.width, height: coverGeo.frontPanel.height }
      : sizeToMm(project.size);
  const bleedMm = coverGeo ? coverGeo.wrap : project.bleed;
  const coverGuides = coverGeo && coverSpec ? coverGuideInfo(coverGeo, coverSpec, exportSettings.coverWrapMm, margins.edge) : null;
  // content pages: bound side
  const inner = selection > 0 ? gutterSide(selection, firstPageSide(project)) : null;

  const master = selection > 0 ? masterFor(project, selection) : undefined;

  const selectThisPage = () => {
    if (!selected) {
      setSelectedPageIndex(selection);
      setActiveSlotId(null);
    }
  };

  /** `slotId` null: dropped beside the slots */
  const handleDrop = (slotId: string | null) => (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const fromSlot = parseSlotDrag(e.dataTransfer.getData(SLOT_DRAG_TYPE));
    const imageId = e.dataTransfer.getData('imageId');
    // an image pulled out of its slot and dropped beside the slots stays where it was
    if (fromSlot ? slotId === null : !imageId) return;
    selectThisPage();
    dropPhoto(fromSlot ? { kind: 'slot', ...fromSlot } : { kind: 'image', imageId }, pageIndex, slotId, pagePoint(e));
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
      className={`page-preview${inSpread ? ' page-preview-in-spread' : ''}${inSpread && selected ? ' page-preview-selected' : ''}${surface ? ' page-preview-cover-surface' : ''}`}
      data-testid={selected ? 'page-preview' : 'page-preview-facing'}
      data-selection={selection}
      style={{
        position: 'relative',
        background: pageBackground(page, template, master),
        // true page proportions; container queries scale text to print size
        aspectRatio: `${pageMm.width} / ${pageMm.height}`,
        containerType: 'inline-size',
        maxWidth: fill
          ? 'none'
          : !inSpread && pageMm.height > pageMm.width
            ? `calc(600px * ${pageMm.width / pageMm.height})`
            : undefined,
      }}
      onDragOver={handleDragOver}
      onDrop={handleDrop(null)}
      onClick={() => {
        selectThisPage();
        setActiveSlotId(null);
      }}
    >
      {surface && !showGuides && (
        // where the spine runs (always shown: the photo continues over it)
        <div
          className="cover-surface-spine"
          data-testid="cover-surface-spine"
          aria-hidden="true"
          style={{
            left: `${((surface.spine.x - surface.trimBox.x) / surface.trimWidth) * 100}%`,
            width: `${(surface.spine.width / surface.trimWidth) * 100}%`,
          }}
        />
      )}
      {master && <MasterLayer project={project} master={master} pageNumber={selection} page={page} template={template} />}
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
            pageMmOverride={coverGeo ? pageMm : undefined}
            bleedOverride={coverGeo ? bleedMm : undefined}
          />
        );
      })}
      {showGuides && (
        <PageGuides
          pageIndex={pageIndex}
          widthMm={pageMm.width}
          heightMm={pageMm.height}
          bleed={bleedMm}
          innerSide={
            inSpread && side
              ? side === 'left'
                ? 'right'
                : 'left'
              : inner && project.bindingBleed === false && exportSettings.pageLayout !== 'spreads'
                ? inner
                : undefined
          }
          edgeMm={margins.edge}
          gutter={inner ? { side: inner, mm: margins.gutter } : undefined}
          outerLabel={coverGuides?.outerLabel}
          spineSafeMm={coverGuides?.spineSafeMm}
          surfaceSpine={
            surface ? { x: surface.spine.x - surface.trimBox.x, width: surface.spine.width } : undefined
          }
        />
      )}
    </div>
  );
}

