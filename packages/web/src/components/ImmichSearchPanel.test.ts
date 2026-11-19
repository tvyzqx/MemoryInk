import { describe, it, expect } from 'vitest';
import { dayBoundary, searchName, toSearch, type SearchForm } from './ImmichSearchPanel';

const empty: SearchForm = {
  query: '',
  text: '',
  textField: 'description',
  city: '',
  from: '',
  to: '',
  albumId: '',
  personIds: [],
  favorites: false,
};

describe('immich search form', () => {
  it('needs at least one criterion', () => {
    expect(toSearch(empty)).toBeNull();
    expect(toSearch({ ...empty, query: '   ' })).toBeNull();
  });

  it('turns local days into a whole-day period', () => {
    expect(new Date(dayBoundary('2024-06-01', false)!).getHours()).toBe(0);
    const end = new Date(dayBoundary('2024-06-30', true)!);
    expect([end.getDate(), end.getHours(), end.getMinutes()]).toEqual([30, 23, 59]);
    expect(dayBoundary('', false)).toBeUndefined();
  });

  it('maps the form to the API request', () => {
    const search = toSearch({
      ...empty,
      query: ' Strand ',
      text: 'Oma',
      textField: 'ocr',
      city: 'Kiel',
      from: '2024-06-01',
      to: '2024-08-31',
      albumId: 'al1',
      personIds: ['p1'],
      favorites: true,
    });
    expect(search).toEqual({
      query: 'Strand',
      ocr: 'Oma',
      city: 'Kiel',
      takenAfter: dayBoundary('2024-06-01', false),
      takenBefore: dayBoundary('2024-08-31', true),
      albumIds: ['al1'],
      personIds: ['p1'],
      isFavorite: true,
    });
  });

  it('names the found collection after the criteria', () => {
    const albums = [{ id: 'al1', albumName: 'Sommer', assetCount: 3 }];
    const people = [{ id: 'p1', name: 'Anna' }];
    expect(searchName({ ...empty, query: 'Strand', personIds: ['p1'], from: '2024-06-01', to: '2024-06-30' }, albums, people)).toBe(
      'Strand · Anna · 1. Juni 2024 – 30. Juni 2024',
    );
    expect(searchName({ ...empty, albumId: 'al1', from: '2024-06-01' }, albums, people)).toBe('Sommer · ab 1. Juni 2024');
    expect(searchName({ ...empty, favorites: true }, albums, people)).toBe('Favoriten');
  });
});
