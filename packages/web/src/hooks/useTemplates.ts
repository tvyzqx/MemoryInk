import { useEffect } from 'react';
import { useAppStore } from '../store';
import type { BookTemplate, PageTemplate } from '@memoryink/core';

// Import templates statically for now
// In production, these would be loaded from an API
import fullBleed from '../../../../templates/pages/full-bleed.json';
import grid2x2 from '../../../../templates/pages/grid-2x2.json';
import twoLandscape from '../../../../templates/pages/two-landscape.json';
import twoPortrait from '../../../../templates/pages/two-portrait.json';
import titlePage from '../../../../templates/pages/title-page.json';
import oneLargeTwoSmall from '../../../../templates/pages/one-large-two-small.json';

import travelClassic from '../../../../templates/books/travel-classic.json';
import minimalWhite from '../../../../templates/books/minimal-white.json';

const pageTemplates: PageTemplate[] = [
  fullBleed as PageTemplate,
  grid2x2 as PageTemplate,
  twoLandscape as PageTemplate,
  twoPortrait as PageTemplate,
  titlePage as PageTemplate,
  oneLargeTwoSmall as PageTemplate,
];

const bookTemplates: BookTemplate[] = [
  travelClassic as BookTemplate,
  minimalWhite as BookTemplate,
];

export function useTemplates() {
  const loadTemplates = useAppStore((state) => state.loadTemplates);

  useEffect(() => {
    loadTemplates(bookTemplates, pageTemplates);
  }, [loadTemplates]);
}
