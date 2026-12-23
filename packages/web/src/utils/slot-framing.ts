import {
  BACK_COVER_PAGE_INDEX,
  COVER_PAGE_INDEX,
  coverGeometryFor,
  sizeToMm,
  type BookProject,
  type ExportSettings,
  type ImageSlotContent,
  type SlotDefinition,
} from '@memoryink/core';
import { overhangOf, type Overhang } from './zoom-pan';

/** Print size of a page: cover panels can be larger than the book format, a surface is the whole cover */
export function pageSizeMm(project: BookProject, exportSettings: ExportSettings, pageIndex: number): { width: number; height: number } {
  if (pageIndex !== COVER_PAGE_INDEX && pageIndex !== BACK_COVER_PAGE_INDEX) return sizeToMm(project.size);
  const cover = coverGeometryFor(project, exportSettings);
  return pageIndex === COVER_PAGE_INDEX && project.coverSpread === true
    ? { width: cover.trimWidth, height: cover.trimHeight }
    : { width: cover.frontPanel.width, height: cover.frontPanel.height };
}

/** Part of the image in a slot that "cover" cuts off */
export function slotOverhang(
  project: BookProject,
  exportSettings: ExportSettings,
  pageIndex: number,
  slot: Pick<SlotDefinition, 'width' | 'height'>,
  content: Pick<ImageSlotContent, 'imageId' | 'rotation'>,
): Overhang {
  const image = project.images.find((i) => i.id === content.imageId);
  const page = pageSizeMm(project, exportSettings, pageIndex);
  return overhangOf(
    image?.metadata.width ?? 0,
    image?.metadata.height ?? 0,
    content.rotation,
    (slot.width * page.width) / (slot.height * page.height),
  );
}
