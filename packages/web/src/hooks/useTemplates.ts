import { useEffect } from 'react';
import { useAppStore } from '../store';
import type { BookTemplate, PageTemplate } from '@memoryink/core';

// Import templates statically for now
// In production, these would be loaded from an API
import fullBleed from '../../../../templates/pages/full-bleed.json';
import grid2x2 from '../../../../templates/pages/grid-2x2.json';
import grid2x3 from '../../../../templates/pages/grid-2x3.json';
import grid3x3 from '../../../../templates/pages/grid-3x3.json';
import twoLandscape from '../../../../templates/pages/two-landscape.json';
import twoPortrait from '../../../../templates/pages/two-portrait.json';
import threeVertical from '../../../../templates/pages/three-vertical.json';
import titlePage from '../../../../templates/pages/title-page.json';
import oneLargeTwoSmall from '../../../../templates/pages/one-large-two-small.json';
import oneTopThreeBottom from '../../../../templates/pages/one-top-three-bottom.json';
import collageFive from '../../../../templates/pages/collage-five.json';
import textLeftImageRight from '../../../../templates/pages/text-left-image-right.json';
import panorama from '../../../../templates/pages/panorama.json';
import centerFocus from '../../../../templates/pages/center-focus.json';
import imageWithCaption from '../../../../templates/pages/image-with-caption.json';
import twoLargeTextCenter from '../../../../templates/pages/two-large-text-center.json';
import backCover from '../../../../templates/pages/back-cover.json';
import coverPanorama from '../../../../templates/pages/cover-panorama.json';
import coverPanoramaTitle from '../../../../templates/pages/cover-panorama-title.json';
import coverFrontBack from '../../../../templates/pages/cover-front-back.json';

import travelClassic from '../../../../templates/books/travel-classic.json';
import minimalWhite from '../../../../templates/books/minimal-white.json';
import weddingElegant from '../../../../templates/books/wedding-elegant.json';
import babyPastel from '../../../../templates/books/baby-pastel.json';
import yearbookModern from '../../../../templates/books/yearbook-modern.json';
import portfolioDark from '../../../../templates/books/portfolio-dark.json';
import cookbookRustic from '../../../../templates/books/cookbook-rustic.json';

const pageTemplates: PageTemplate[] = [
  fullBleed as PageTemplate,
  grid2x2 as PageTemplate,
  grid2x3 as PageTemplate,
  grid3x3 as PageTemplate,
  twoLandscape as PageTemplate,
  twoPortrait as PageTemplate,
  threeVertical as PageTemplate,
  titlePage as PageTemplate,
  oneLargeTwoSmall as PageTemplate,
  oneTopThreeBottom as PageTemplate,
  collageFive as PageTemplate,
  textLeftImageRight as PageTemplate,
  panorama as PageTemplate,
  centerFocus as PageTemplate,
  imageWithCaption as PageTemplate,
  twoLargeTextCenter as PageTemplate,
  backCover as PageTemplate,
  // cover as one surface (back | spine | front)
  coverPanoramaTitle as PageTemplate,
  coverPanorama as PageTemplate,
  coverFrontBack as PageTemplate,
];

const bookTemplates: BookTemplate[] = [
  travelClassic as BookTemplate,
  minimalWhite as BookTemplate,
  weddingElegant as BookTemplate,
  babyPastel as BookTemplate,
  yearbookModern as BookTemplate,
  portfolioDark as BookTemplate,
  cookbookRustic as BookTemplate,
];

export function useTemplates() {
  const loadTemplates = useAppStore((state) => state.loadTemplates);

  useEffect(() => {
    loadTemplates(bookTemplates, pageTemplates);
  }, [loadTemplates]);
}
