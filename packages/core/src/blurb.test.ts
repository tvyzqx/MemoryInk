import { describe, it, expect } from 'vitest';
import { dateRangeOf, formatDateRange, formatDateRangePhrase, suggestBackCoverTexts } from './blurb.js';
import type { BookProject, ProjectImage } from './index.js';

const d = (y: number, m: number, day: number, h = 12) => new Date(y, m - 1, day, h);
const range = (a: Date, b: Date) => ({ start: a, end: b });

describe('formatDateRange', () => {
  it.each([
    [d(2026, 7, 3), d(2026, 7, 3, 20), '3. Juli 2026', 'am 3. Juli 2026'],
    [d(2026, 7, 3), d(2026, 7, 17), '3.–17. Juli 2026', 'vom 3. bis 17. Juli 2026'],
    [d(2026, 6, 28), d(2026, 7, 17), '28. Juni – 17. Juli 2026', 'vom 28. Juni bis 17. Juli 2026'],
    [d(2025, 12, 28), d(2026, 1, 4), '28. Dezember 2025 – 4. Januar 2026', 'vom 28. Dezember 2025 bis 4. Januar 2026'],
    [d(2026, 3, 1), d(2026, 10, 30), 'März – Oktober 2026', 'von März bis Oktober 2026'],
    [d(2025, 12, 1), d(2026, 5, 30), 'Dezember 2025 – Mai 2026', 'von Dezember 2025 bis Mai 2026'],
    [d(2019, 5, 1), d(2026, 5, 30), '2019–2026', 'von 2019 bis 2026'],
  ])('%s – %s', (a, b, compact, phrase) => {
    expect(formatDateRange(range(a, b))).toBe(compact);
    expect(formatDateRangePhrase(range(a, b))).toBe(phrase);
  });
});

describe('dateRangeOf', () => {
  it('takes the earliest and latest valid date, also from strings', () => {
    const r = dateRangeOf([d(2026, 7, 10), undefined, '2026-07-03T10:00:00', new Date('x'), new Date(1850, 0, 1), d(2026, 7, 5)]);
    expect(r?.start.getDate()).toBe(3);
    expect(r?.end.getDate()).toBe(10);
  });
  it('is null without dates', () => {
    expect(dateRangeOf([undefined, null])).toBeNull();
  });
});

const img = (id: string, date?: Date): ProjectImage => ({
  id,
  used: false,
  metadata: { filename: `${id}.jpg`, path: id, width: 100, height: 100, fileSize: 1, mimeType: 'image/jpeg', exif: { dateTaken: date } },
});
const page = (...ids: string[]) => ({
  id: ids.join('-') || 'empty',
  templateId: 't',
  content: ids.map((imageId, i) => ({ slotId: `s${i}`, type: 'image' as const, imageId })),
});
type P = Pick<BookProject, 'name' | 'images' | 'cover' | 'backCover' | 'pages'>;

describe('suggestBackCoverTexts', () => {
  const project: P = {
    name: 'Sommer in Ligurien',
    images: [img('a', d(2026, 7, 3)), img('b', d(2026, 7, 17)), img('c', d(2020, 1, 1))],
    cover: page('a'),
    pages: [page('a', 'b'), page()],
  };

  it('uses the period of the photos in the book', () => {
    const texts = suggestBackCoverTexts(project).map((s) => s.text);
    expect(texts).toEqual([
      'Sommer in Ligurien\n3.–17. Juli 2026',
      'Sommer in Ligurien\n3.–17. Juli 2026\n\n2 Fotos auf 2 Seiten',
      'Erinnerungen an „Sommer in Ligurien“ – festgehalten vom 3. bis 17. Juli 2026.',
      '3.–17. Juli 2026',
    ]);
  });

  it('falls back to all photos and leaves out the default name', () => {
    const texts = suggestBackCoverTexts({ ...project, name: 'Mein Fotobuch', cover: page(), pages: [] }).map((s) => s.text);
    expect(texts).toEqual(['2020–2026', 'Erinnerungen, festgehalten von 2020 bis 2026.']);
  });

  it('works without dates', () => {
    const texts = suggestBackCoverTexts({ ...project, images: [img('a'), img('b')] }).map((s) => s.text);
    expect(texts).toEqual(['Sommer in Ligurien', 'Sommer in Ligurien\n\n2 Fotos auf 2 Seiten', 'Erinnerungen an „Sommer in Ligurien“.']);
  });

  it('is empty when there is nothing to say', () => {
    expect(suggestBackCoverTexts({ name: ' Mein Fotobuch ', images: [], cover: page(), pages: [] })).toEqual([]);
  });
});
