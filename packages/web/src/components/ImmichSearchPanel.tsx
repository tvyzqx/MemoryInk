import { useEffect, useRef, useState } from 'react';
import {
  fetchCities,
  fetchPeople,
  searchAssets,
  type ImmichAlbum,
  type ImmichAsset,
  type ImmichPerson,
  type ImmichSearch,
} from '../api/immich';
import type { ThumbnailCache } from './RemoteThumb';
import { AssetPicker, inputStyle, type RemoteImport } from './ImmichAssetPicker';

type TextField = 'description' | 'ocr' | 'fileName';

const TEXT_FIELDS: Array<[TextField, string]> = [
  ['description', 'Beschreibung'],
  ['ocr', 'Text im Bild'],
  ['fileName', 'Dateiname'],
];

const labelStyle = { display: 'block', marginBottom: 'var(--spacing-xs)', fontWeight: 500, fontSize: '0.8125rem' } as const;
const fieldStyle = { marginBottom: 'var(--spacing-sm)' } as const;
const smallInput = { ...inputStyle, padding: '6px var(--spacing-sm)' } as const;

export interface SearchForm {
  query: string;
  text: string;
  textField: TextField;
  city: string;
  from: string;
  to: string;
  albumId: string;
  personIds: string[];
  favorites: boolean;
}

const EMPTY: SearchForm = {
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

/** Local calendar day (YYYY-MM-DD) → ISO timestamp at its start or end */
export function dayBoundary(day: string, end: boolean): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return undefined;
  const date = end
    ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999)
    : new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return date.toISOString();
}

/** The API request of the form; null without any criterion */
export function toSearch(form: SearchForm): ImmichSearch | null {
  const search: ImmichSearch = {};
  if (form.query.trim()) search.query = form.query.trim();
  if (form.text.trim()) search[form.textField] = form.text.trim();
  if (form.city.trim()) search.city = form.city.trim();
  const after = dayBoundary(form.from, false);
  const before = dayBoundary(form.to, true);
  if (after) search.takenAfter = after;
  if (before) search.takenBefore = before;
  if (form.albumId) search.albumIds = [form.albumId];
  if (form.personIds.length) search.personIds = form.personIds;
  if (form.favorites) search.isFavorite = true;
  return Object.keys(search).length ? search : null;
}

const dayFormat = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short', year: 'numeric' });

function formatDay(day: string): string {
  const iso = dayBoundary(day, false);
  return iso ? dayFormat.format(new Date(iso)) : day;
}

/** Name of the found collection (becomes the project name): „Strand · Anna · 1. Juni 2024 – 31. Aug. 2024“ */
export function searchName(form: SearchForm, albums: ImmichAlbum[], people: ImmichPerson[]): string {
  const parts: string[] = [];
  if (form.query.trim()) parts.push(form.query.trim());
  if (form.text.trim()) parts.push(form.text.trim());
  const names = form.personIds.map((id) => people.find((p) => p.id === id)?.name).filter(Boolean) as string[];
  if (names.length) parts.push(names.join(', '));
  if (form.city.trim()) parts.push(form.city.trim());
  const album = albums.find((a) => a.id === form.albumId);
  if (album) parts.push(album.albumName);
  if (form.from && form.to) parts.push(form.from === form.to ? formatDay(form.from) : `${formatDay(form.from)} – ${formatDay(form.to)}`);
  else if (form.from) parts.push(`ab ${formatDay(form.from)}`);
  else if (form.to) parts.push(`bis ${formatDay(form.to)}`);
  if (form.favorites) parts.push('Favoriten');
  return parts.join(' · ') || 'immich-Suche';
}

interface Result {
  name: string;
  assets: ImmichAsset[];
  truncated: boolean;
  mode: 'smart' | 'metadata';
}

/** Search the immich library by content, text, place, time, people and album */
export function ImmichSearchPanel({ albums, thumbs, remote }: { albums: ImmichAlbum[]; thumbs: ThumbnailCache; remote: RemoteImport }) {
  const [form, setForm] = useState<SearchForm>(EMPTY);
  const [people, setPeople] = useState<ImmichPerson[]>([]);
  const [peopleError, setPeopleError] = useState('');
  const [cities, setCities] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const request = useRef(0);

  useEffect(() => {
    let alive = true;
    fetchPeople()
      .then((p) => alive && setPeople(p))
      .catch((err) => alive && setPeopleError(err instanceof Error ? err.message : String(err)));
    fetchCities()
      .then((c) => alive && setCities(c))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const set = <K extends keyof SearchForm>(key: K, value: SearchForm[K]) => setForm((f) => ({ ...f, [key]: value }));

  const togglePerson = (id: string) =>
    setForm((f) => ({ ...f, personIds: f.personIds.includes(id) ? f.personIds.filter((p) => p !== id) : [...f.personIds, id] }));

  const runSearch = async (event?: React.FormEvent) => {
    event?.preventDefault();
    const search = toSearch(form);
    if (!search) {
      setSearchError('Bitte mindestens ein Suchkriterium angeben.');
      return;
    }
    if (form.from && form.to && form.from > form.to) {
      setSearchError('Das Startdatum liegt nach dem Enddatum.');
      return;
    }
    const id = ++request.current;
    setSearching(true);
    setSearchError('');
    remote.setError('');
    try {
      const found = await searchAssets(search);
      if (id !== request.current) return;
      setResult({ name: searchName(form, albums, people), ...found });
    } catch (err) {
      if (id === request.current) setSearchError('Suche fehlgeschlagen: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      if (id === request.current) setSearching(false);
    }
  };

  if (result) {
    const note =
      result.mode === 'smart'
        ? `Inhaltssuche: die ${result.assets.length} besten Treffer${result.truncated ? ' (weitere ähnliche Bilder gibt es)' : ''}. Unpassende einfach abwählen.`
        : result.truncated
          ? `Mehr als ${result.assets.length} Treffer – nur die ersten werden angezeigt. Bitte die Suche eingrenzen.`
          : undefined;
    return (
      <AssetPicker
        title={result.name}
        groupLabel="Gefundene Bilder"
        collectionName={result.name}
        assets={result.assets}
        loading={false}
        loadingText=""
        emptyText="Keine Bilder gefunden."
        note={note}
        thumbs={thumbs}
        remote={remote}
        onBack={() => {
          setResult(null);
          remote.setError('');
        }}
        backLabel="← Suche ändern"
      />
    );
  }

  return (
    <form onSubmit={runSearch} aria-label="immich durchsuchen">
      <div style={fieldStyle}>
        <label style={labelStyle} htmlFor="immich-query">
          Bildinhalt
        </label>
        <input
          id="immich-query"
          type="search"
          placeholder="z. B. Strand bei Sonnenuntergang, Geburtstagstorte"
          value={form.query}
          onChange={(e) => set('query', e.target.value)}
          style={smallInput}
        />
      </div>

      <div style={fieldStyle}>
        <label style={labelStyle} htmlFor="immich-text">
          Text
        </label>
        <div style={{ display: 'flex', gap: 'var(--spacing-xs)' }}>
          <select
            aria-label="Text suchen in"
            value={form.textField}
            onChange={(e) => set('textField', e.target.value as TextField)}
            style={{ ...smallInput, width: 'auto' }}
          >
            {TEXT_FIELDS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <input id="immich-text" type="search" value={form.text} onChange={(e) => set('text', e.target.value)} style={smallInput} />
        </div>
      </div>

      <div style={{ ...fieldStyle, display: 'flex', gap: 'var(--spacing-sm)', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 140px' }}>
          <label style={labelStyle} htmlFor="immich-from">
            Von
          </label>
          <input id="immich-from" type="date" value={form.from} onChange={(e) => set('from', e.target.value)} style={smallInput} />
        </div>
        <div style={{ flex: '1 1 140px' }}>
          <label style={labelStyle} htmlFor="immich-to">
            Bis
          </label>
          <input id="immich-to" type="date" value={form.to} onChange={(e) => set('to', e.target.value)} style={smallInput} />
        </div>
      </div>

      <div style={{ ...fieldStyle, display: 'flex', gap: 'var(--spacing-sm)', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 140px' }}>
          <label style={labelStyle} htmlFor="immich-city">
            Ort
          </label>
          <input
            id="immich-city"
            list="immich-cities"
            value={form.city}
            onChange={(e) => set('city', e.target.value)}
            placeholder="Stadt"
            style={smallInput}
          />
          <datalist id="immich-cities">
            {cities.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </div>
        <div style={{ flex: '1 1 140px' }}>
          <label style={labelStyle} htmlFor="immich-album">
            Album
          </label>
          <select id="immich-album" value={form.albumId} onChange={(e) => set('albumId', e.target.value)} style={smallInput}>
            <option value="">Ganze Bibliothek</option>
            {albums.map((a) => (
              <option key={a.id} value={a.id}>
                {a.albumName}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div style={fieldStyle}>
        <span style={labelStyle}>Personen</span>
        {peopleError ? (
          <span style={{ color: 'var(--color-text-muted)', fontSize: '0.8125rem' }}>Nicht verfügbar ({peopleError}).</span>
        ) : people.length === 0 ? (
          <span style={{ color: 'var(--color-text-muted)', fontSize: '0.8125rem' }}>Keine benannten Personen in immich.</span>
        ) : (
          <div role="group" aria-label="Personen" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--spacing-xs)', maxHeight: 120, overflowY: 'auto' }}>
            {people.map((p) => {
              const on = form.personIds.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={on}
                  className={`btn ${on ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ fontSize: '0.75rem', padding: '2px 10px' }}
                  onClick={() => togglePerson(p.id)}
                >
                  {p.name}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <label style={{ display: 'flex', gap: 'var(--spacing-sm)', alignItems: 'center', fontSize: '0.875rem', marginBottom: 'var(--spacing-md)' }}>
        <input type="checkbox" checked={form.favorites} onChange={(e) => set('favorites', e.target.checked)} />
        Nur Favoriten
      </label>

      {searchError && (
        <div role="alert" style={{ color: 'var(--color-danger)', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
          {searchError}
        </div>
      )}

      <div style={{ display: 'flex', gap: 'var(--spacing-sm)' }}>
        <button type="submit" className="btn btn-primary" disabled={searching} style={{ flex: 1 }}>
          {searching ? 'Suche …' : 'Suchen'}
        </button>
        <button type="button" className="btn btn-secondary" disabled={searching} onClick={() => setForm(EMPTY)}>
          Zurücksetzen
        </button>
      </div>
    </form>
  );
}
