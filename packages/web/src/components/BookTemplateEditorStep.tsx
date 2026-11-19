import { useMemo, useRef, useState } from 'react';
import type { BookTemplate, ColorScheme, PageSequenceItem, PageTemplate } from '@memoryink/core';
import {
  BUNDLED_FONTS,
  CUSTOM_TEMPLATE_CATEGORY,
  bookTemplateFromProject,
  convertUnit,
  exportBookTemplateBundle,
  importBookTemplateBundle,
  isCoverSpreadTemplate,
  newCustomBookTemplateId,
  sanitizeBookTemplate,
} from '@memoryink/core';
import { useAppStore } from '../store';
import { PageTemplatePreview } from './PageTemplatePreview';

// ============================================
// Book template editor: format, cover and page sequence of an own book template
// ============================================

type RepeatMode = 'once' | 'count' | 'auto';

const DEFAULT_COLORS: ColorScheme = { primary: '#334155', secondary: '#94a3b8', background: '#ffffff', text: '#1e293b' };
const COLOR_LABELS: Record<keyof ColorScheme, string> = {
  primary: 'Hauptfarbe',
  secondary: 'Zweitfarbe',
  background: 'Hintergrund',
  text: 'Text',
};
const EXTRA_FORMATS = [
  { width: 210, height: 297 },
  { width: 297, height: 210 },
  { width: 300, height: 300 },
];

const repeatMode = (r: PageSequenceItem['repeat']): RepeatMode => (r === 'once' || r === 'auto' ? r : 'count');
const fmt = (w: number, h: number) => `${w} × ${h} mm`;
const inputStyle = { width: '100%', padding: '6px 8px', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)' } as const;

/** Format in mm (templates from files may use another unit) */
function inMm(book: BookTemplate): BookTemplate {
  const { width, height, unit } = book.defaultSize;
  if (unit === 'mm') return book;
  const mm = (v: number) => Math.round(convertUnit(v, unit, 'mm') * 10) / 10;
  return { ...book, defaultSize: { width: mm(width), height: mm(height), unit: 'mm' } };
}

const contentKey = (b: BookTemplate) => JSON.stringify(b);

export function BookTemplateEditorStep() {
  const {
    builtInBookTemplates,
    customBookTemplates,
    saveCustomBookTemplate,
    deleteCustomBookTemplate,
    bookTemplateEditor,
    closeBookTemplateEditor,
    pageTemplates,
    builtInPageTemplates,
    customTemplates,
    saveCustomTemplate,
    project,
  } = useAppStore();

  const builtInPageIds = useMemo(() => new Set(builtInPageTemplates.map((t) => t.id)), [builtInPageTemplates]);
  const builtInBookIds = useMemo(() => new Set(builtInBookTemplates.map((t) => t.id)), [builtInBookTemplates]);

  /** Editor content for a template: own ones keep their id, built-in ones become a copy */
  const draftFor = (template: BookTemplate | undefined, fromProject = false): BookTemplate => {
    if (template) {
      const own = !builtInBookIds.has(template.id);
      return inMm({
        ...template,
        id: own ? template.id : newCustomBookTemplateId(),
        name: own ? template.name : `${template.name} (Kopie)`,
        pageSequence: template.pageSequence.map((s) => ({ ...s })),
      });
    }
    if (fromProject && project) return inMm({ id: newCustomBookTemplateId(), ...bookTemplateFromProject(project) });
    const cover = pageTemplates.find((t) => t.id === 'title-page') ?? pageTemplates[0];
    return inMm({
      id: newCustomBookTemplateId(),
      name: 'Mein Buch-Template',
      category: CUSTOM_TEMPLATE_CATEGORY,
      defaultSize: project ? { ...project.size } : { width: 210, height: 210, unit: 'mm' },
      bleed: project?.bleed ?? 3,
      coverTemplateId: cover?.id ?? 'title-page',
      pageSequence: [],
    });
  };

  const [draft, setDraft] = useState<BookTemplate>(() => {
    const id = bookTemplateEditor?.templateId;
    const all = [...builtInBookTemplates, ...customBookTemplates];
    return draftFor(id ? all.find((t) => t.id === id) : undefined, bookTemplateEditor?.fromProject);
  });
  const [savedKey, setSavedKey] = useState(() =>
    bookTemplateEditor?.templateId && customBookTemplates.some((t) => t.id === bookTemplateEditor.templateId) ? contentKey(draft) : '',
  );
  const dirty = contentKey(draft) !== savedKey;
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Which page the palette picks a template for (null: palette adds to the sequence) */
  const [picking, setPicking] = useState<null | 'cover' | 'back'>(null);
  const [paletteFilter, setPaletteFilter] = useState<'all' | 'own'>('all');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const dragFrom = useRef<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const update = (patch: Partial<BookTemplate>) => {
    setNote(null);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const setSequence = (fn: (seq: PageSequenceItem[]) => PageSequenceItem[]) => update({ pageSequence: fn(draft.pageSequence) });

  const aspect = draft.defaultSize.width / draft.defaultSize.height || 1;
  const thumb = (w: number) => ({ width: w, height: Math.round(w / aspect) });
  const byId = useMemo(() => new Map(pageTemplates.map((t) => [t.id, t])), [pageTemplates]);
  const ownIds = useMemo(() => new Set(customTemplates.map((t) => t.id)), [customTemplates]);
  const libraryHasCurrent = customBookTemplates.some((t) => t.id === draft.id);

  const formats = useMemo(() => {
    const seen = new Map<string, { width: number; height: number }>();
    for (const b of builtInBookTemplates.map(inMm)) seen.set(fmt(b.defaultSize.width, b.defaultSize.height), b.defaultSize);
    for (const f of EXTRA_FORMATS) seen.set(fmt(f.width, f.height), f);
    return [...seen.entries()];
  }, [builtInBookTemplates]);
  const currentFormat = fmt(draft.defaultSize.width, draft.defaultSize.height);

  const palette = pageTemplates.filter((t) => !isCoverSpreadTemplate(t) && (paletteFilter === 'all' || ownIds.has(t.id)));
  const autoCount = draft.pageSequence.filter((s) => s.repeat === 'auto').length;
  const fixedPages = draft.pageSequence.reduce((n, s) => n + (s.repeat === 'once' ? 1 : s.repeat === 'auto' ? 0 : s.repeat), 0);

  // ── Actions ──────────────────────────────────────────────────────────────

  const confirmDiscard = () => !dirty || window.confirm('Ungespeicherte Änderungen am Buch-Template verwerfen?');

  const load = (template: BookTemplate | undefined, fromProject = false) => {
    if (!confirmDiscard()) return;
    const next = draftFor(template, fromProject);
    setDraft(next);
    setSavedKey(template && customBookTemplates.some((t) => t.id === template.id) ? contentKey(next) : '');
    setNote(null);
    setError(null);
    setPicking(null);
  };

  const save = () => {
    const clean = sanitizeBookTemplate(draft);
    if (!clean) {
      setError('Das Buch-Template ist unvollständig (Format oder Titelseite fehlt).');
      return;
    }
    saveCustomBookTemplate(clean);
    setDraft(clean);
    setSavedKey(contentKey(clean));
    setError(null);
    setNote('Gespeichert');
  };

  const leave = () => {
    if (!confirmDiscard()) return;
    closeBookTemplateEditor(libraryHasCurrent ? draft.id : undefined);
  };

  const download = () => {
    const bundle = exportBookTemplateBundle(draft, pageTemplates, builtInPageIds);
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `buch-template-${draft.name.trim().replace(/[^\wäöüÄÖÜß-]+/g, '-') || 'eigenes'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importJson = (text: string) => {
    setNote(null);
    try {
      const result = importBookTemplateBundle(JSON.parse(text), {
        builtInPageIds,
        pageLibrary: customTemplates,
        bookIdsTaken: new Set([...builtInBookIds, ...customBookTemplates.map((t) => t.id)]),
      });
      if (!confirmDiscard()) return;
      for (const t of result.pageTemplates) saveCustomTemplate(t);
      setDraft(inMm(result.bookTemplate));
      setSavedKey('');
      setPasteOpen(false);
      setPasteText('');
      setError(
        result.missingPageTemplateIds.length > 0
          ? `Importiert, aber ${result.missingPageTemplateIds.length} Seitenvorlage(n) fehlen: ${result.missingPageTemplateIds.join(', ')}`
          : null,
      );
      setNote(
        result.pageTemplates.length > 0
          ? `Importiert (mit ${result.pageTemplates.length} Seitenvorlage(n) in „Meine Vorlagen“) – noch nicht gespeichert`
          : 'Importiert – noch nicht gespeichert',
      );
    } catch (err) {
      setError(err instanceof SyntaxError ? 'Keine gültige JSON-Datei.' : (err as Error).message);
    }
  };

  const onPaletteClick = (t: PageTemplate) => {
    if (picking === 'cover') {
      update({ coverTemplateId: t.id });
      setPicking(null);
    } else if (picking === 'back') {
      update({ backCoverTemplateId: t.id });
      setPicking(null);
    } else {
      setSequence((seq) => [...seq, { templateId: t.id, repeat: 'auto' }]);
    }
  };

  const move = (from: number, to: number) =>
    setSequence((seq) => {
      if (to < 0 || to >= seq.length || from === to) return seq;
      const next = [...seq];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item!);
      return next;
    });

  const setRepeat = (index: number, repeat: PageSequenceItem['repeat']) =>
    setSequence((seq) => seq.map((s, i) => (i === index ? { ...s, repeat } : s)));

  const toggleFont = (family: string) => {
    const fonts = draft.fonts ?? [];
    const next = fonts.includes(family) ? fonts.filter((f) => f !== family) : [...fonts, family];
    update({ fonts: next.length > 0 ? next : undefined });
  };

  const templateName = (id: string) => byId.get(id)?.name ?? `fehlt: ${id}`;

  // ── Render ───────────────────────────────────────────────────────────────

  return (
    <div className="book-editor" data-testid="book-template-editor">
      <div className="book-editor-header">
        <button className="btn btn-secondary" onClick={leave}>
          ← Zurück
        </button>
        <h2>Buch-Template-Editor</h2>
        {dirty && <span className="book-editor-muted" data-testid="book-template-dirty">Nicht gespeichert</span>}
        {note && <span role="status" className="book-editor-ok">{note}</span>}
        {error && <span role="alert" className="book-editor-error">{error}</span>}
      </div>

      <div className="book-editor-body">
        {/* ── Left: properties, actions, library ── */}
        <aside className="book-editor-side">
          <label>
            <span className="section-title">Name</span>
            <input type="text" data-testid="book-template-name" value={draft.name} onChange={(e) => update({ name: e.target.value })} style={inputStyle} />
          </label>
          <label>
            <span className="section-title">Kategorie</span>
            <input type="text" value={draft.category} onChange={(e) => update({ category: e.target.value })} style={inputStyle} />
          </label>
          <label>
            <span className="section-title">Beschreibung</span>
            <textarea rows={2} value={draft.description ?? ''} onChange={(e) => update({ description: e.target.value || undefined })} style={inputStyle} />
          </label>

          <div>
            <div className="section-title">Format</div>
            <select
              data-testid="book-template-format"
              value={formats.some(([k]) => k === currentFormat) ? currentFormat : ''}
              onChange={(e) => {
                const f = formats.find(([k]) => k === e.target.value)?.[1];
                if (f) update({ defaultSize: { width: f.width, height: f.height, unit: 'mm' } });
              }}
              style={inputStyle}
            >
              <option value="">Eigenes Format</option>
              {formats.map(([k]) => (
                <option key={k} value={k}>{k}</option>
              ))}
            </select>
            <div className="book-editor-row">
              {(['width', 'height'] as const).map((key) => (
                <label key={key}>
                  {key === 'width' ? 'Breite' : 'Höhe'} (mm)
                  <input
                    type="number"
                    min={50}
                    max={1000}
                    data-testid={`book-template-${key}`}
                    value={draft.defaultSize[key]}
                    onChange={(e) => update({ defaultSize: { ...draft.defaultSize, [key]: Number(e.target.value), unit: 'mm' } })}
                    style={inputStyle}
                  />
                </label>
              ))}
            </div>
            <label>
              Beschnitt (mm)
              <input
                type="number"
                min={0}
                max={10}
                step={0.5}
                value={draft.bleed}
                onChange={(e) => update({ bleed: Number(e.target.value) })}
                style={inputStyle}
              />
            </label>
          </div>

          <div>
            <div className="section-title">Schriften ({draft.fonts?.length ?? 0})</div>
            <div className="book-editor-fonts">
              {BUNDLED_FONTS.map((f) => (
                <label key={f.family} style={{ fontFamily: `'${f.family}'` }}>
                  <input type="checkbox" checked={draft.fonts?.includes(f.family) ?? false} onChange={() => toggleFont(f.family)} />
                  {f.family}
                </label>
              ))}
            </div>
          </div>

          <div>
            <label className="book-editor-check">
              <input
                type="checkbox"
                checked={!!draft.colorScheme}
                onChange={(e) => update({ colorScheme: e.target.checked ? { ...DEFAULT_COLORS } : undefined })}
              />
              <span className="section-title" style={{ margin: 0 }}>Farbschema</span>
            </label>
            {draft.colorScheme && (
              <div className="book-editor-colors">
                {(Object.keys(COLOR_LABELS) as (keyof ColorScheme)[]).map((k) => (
                  <label key={k} title={COLOR_LABELS[k]}>
                    <input
                      type="color"
                      value={draft.colorScheme![k]}
                      onChange={(e) => update({ colorScheme: { ...draft.colorScheme!, [k]: e.target.value } })}
                    />
                    {COLOR_LABELS[k]}
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="book-editor-actions">
            <button className="btn btn-primary" data-testid="book-template-save" onClick={save}>
              {libraryHasCurrent ? 'Buch-Template speichern' : 'In meinen Buch-Templates speichern'}
            </button>
            <button
              className="btn btn-secondary"
              data-testid="book-template-from-project"
              disabled={!project || project.pages.length === 0}
              title={project?.pages.length ? 'Format, Titelseite und die Layouts des offenen Projekts übernehmen' : 'Das offene Projekt hat noch keine Seiten'}
              onClick={() => load(undefined, true)}
            >
              Aus aktuellem Projekt übernehmen
            </button>
            <button className="btn btn-secondary" onClick={() => load(undefined)}>
              Neues Buch-Template
            </button>
            <button className="btn btn-secondary" data-testid="book-template-export" onClick={download}>
              Als JSON exportieren
            </button>
            <button className="btn btn-secondary" onClick={() => fileRef.current?.click()}>
              JSON-Datei importieren
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              data-testid="book-template-import-file"
              style={{ display: 'none' }}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) importJson(await file.text());
              }}
            />
            <button className="btn btn-secondary" onClick={() => setPasteOpen((v) => !v)}>
              JSON einfügen
            </button>
            {pasteOpen && (
              <>
                <textarea
                  rows={4}
                  data-testid="book-template-import-text"
                  value={pasteText}
                  placeholder="Exportiertes Buch-Template hier einfügen"
                  onChange={(e) => setPasteText(e.target.value)}
                  style={{ ...inputStyle, fontSize: '0.75rem', fontFamily: 'monospace' }}
                />
                <button className="btn btn-secondary" disabled={!pasteText.trim()} onClick={() => importJson(pasteText)}>
                  Importieren
                </button>
              </>
            )}
          </div>

          <div data-testid="book-template-library">
            <div className="section-title">Meine Buch-Templates ({customBookTemplates.length})</div>
            {customBookTemplates.length === 0 ? (
              <p className="book-editor-muted" style={{ margin: 0 }}>Noch keine gespeichert.</p>
            ) : (
              customBookTemplates.map((t) => (
                <div key={t.id} className={`template-library-item ${t.id === draft.id ? 'selected' : ''}`} data-testid="book-template-library-item">
                  <button className="template-library-open" onClick={() => t.id !== draft.id && load(t)} title="Bearbeiten">
                    <span className="template-library-name">{t.name}</span>
                  </button>
                  <button
                    className="btn btn-secondary btn-icon"
                    aria-label={`${t.name} löschen`}
                    title="Aus „Meine Buch-Templates“ löschen (Projekte behalten ihre Seiten)"
                    onClick={() => {
                      if (window.confirm(`Buch-Template „${t.name}“ löschen?`)) deleteCustomBookTemplate(t.id);
                    }}
                  >
                    ✕
                  </button>
                </div>
              ))
            )}
          </div>
        </aside>

        {/* ── Middle: cover and page sequence ── */}
        <main className="book-editor-main">
          <section>
            <h3>Titelseite</h3>
            <div className={`book-editor-cover ${picking === 'cover' ? 'picking' : ''}`} data-testid="book-template-cover">
              {byId.get(draft.coverTemplateId) ? (
                <PageTemplatePreview template={byId.get(draft.coverTemplateId)!} {...thumb(96)} />
              ) : null}
              <span>{templateName(draft.coverTemplateId)}</span>
              <button
                className={`btn ${picking === 'cover' ? 'btn-primary' : 'btn-secondary'}`}
                data-testid="book-template-pick-cover"
                onClick={() => setPicking((v) => (v === 'cover' ? null : 'cover'))}
              >
                {picking === 'cover' ? 'Rechts eine Vorlage wählen …' : 'Titelseite ändern'}
              </button>
            </div>
          </section>

          <section>
            <h3>Rückseite</h3>
            <div className={`book-editor-cover ${picking === 'back' ? 'picking' : ''}`} data-testid="book-template-back-cover">
              {draft.backCoverTemplateId && byId.get(draft.backCoverTemplateId) ? (
                <PageTemplatePreview template={byId.get(draft.backCoverTemplateId)!} {...thumb(96)} />
              ) : null}
              <span>{draft.backCoverTemplateId ? templateName(draft.backCoverTemplateId) : 'Keine (nur Farbe der Titelseite)'}</span>
              <button
                className={`btn ${picking === 'back' ? 'btn-primary' : 'btn-secondary'}`}
                data-testid="book-template-pick-back-cover"
                onClick={() => setPicking((v) => (v === 'back' ? null : 'back'))}
              >
                {picking === 'back' ? 'Rechts eine Vorlage wählen …' : draft.backCoverTemplateId ? 'Rückseite ändern' : 'Rückseite gestalten'}
              </button>
              {draft.backCoverTemplateId && (
                <button
                  className="btn btn-secondary"
                  data-testid="book-template-remove-back-cover"
                  onClick={() => {
                    setNote(null);
                    setDraft(({ backCoverTemplateId: _removed, ...rest }) => rest);
                    setPicking(null);
                  }}
                >
                  Entfernen
                </button>
              )}
            </div>
          </section>

          <section>
            <h3>Seitenfolge ({draft.pageSequence.length})</h3>
            <p className="book-editor-muted">
              „Einmal“ und „mehrmals“ stehen in dieser Reihenfolge am Anfang des Buchs. Alle „automatisch“-Layouts teilen sich danach die
              übrigen Bilder: Für jede Seite wird das passendste gewählt, möglichst abwechselnd.
            </p>
            {draft.pageSequence.length === 0 ? (
              <p className="book-editor-empty">Noch leer – rechts Seitenvorlagen anklicken, um sie hinzuzufügen.</p>
            ) : (
              <ol className="book-editor-sequence" data-testid="book-template-sequence">
                {draft.pageSequence.map((item, i) => {
                  const t = byId.get(item.templateId);
                  const mode = repeatMode(item.repeat);
                  return (
                    <li
                      key={`${i}-${item.templateId}`}
                      draggable
                      data-testid="book-template-sequence-item"
                      onDragStart={() => {
                        dragFrom.current = i;
                      }}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragFrom.current !== null) move(dragFrom.current, i);
                        dragFrom.current = null;
                      }}
                    >
                      <span className="book-editor-handle" aria-hidden="true">⋮⋮</span>
                      <span className="book-editor-index">{i + 1}</span>
                      {t ? <PageTemplatePreview template={t} {...thumb(64)} /> : <span className="book-editor-missing">?</span>}
                      <span className="book-editor-name">
                        {ownIds.has(item.templateId) && <span title="Eigene Vorlage">★ </span>}
                        {templateName(item.templateId)}
                      </span>
                      <select
                        aria-label={`Wiederholung für ${templateName(item.templateId)}`}
                        value={mode}
                        onChange={(e) => {
                          const m = e.target.value as RepeatMode;
                          setRepeat(i, m === 'count' ? 2 : m);
                        }}
                      >
                        <option value="once">einmal</option>
                        <option value="count">mehrmals</option>
                        <option value="auto">automatisch</option>
                      </select>
                      {mode === 'count' && (
                        <input
                          type="number"
                          min={1}
                          max={500}
                          aria-label="Anzahl Seiten"
                          value={item.repeat as number}
                          onChange={(e) => setRepeat(i, Math.max(1, Math.round(Number(e.target.value)) || 1))}
                        />
                      )}
                      <span className="book-editor-row-actions">
                        <button className="btn btn-secondary btn-icon" title="Nach oben" disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button>
                        <button
                          className="btn btn-secondary btn-icon"
                          title="Nach unten"
                          disabled={i === draft.pageSequence.length - 1}
                          onClick={() => move(i, i + 1)}
                        >
                          ↓
                        </button>
                        <button
                          className="btn btn-secondary btn-icon"
                          title="Entfernen"
                          aria-label={`${templateName(item.templateId)} entfernen`}
                          onClick={() => setSequence((seq) => seq.filter((_, j) => j !== i))}
                        >
                          ✕
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
            <p className="book-editor-muted" data-testid="book-template-summary">
              {fixedPages} feste Seite(n), {autoCount} automatische(s) Layout(s).
              {autoCount === 0 && draft.pageSequence.length > 0 && ' Ohne automatische Layouts bleiben übrige Bilder unbenutzt (außer eigene Vorlagen werden mitverwendet).'}
            </p>
          </section>
        </main>

        {/* ── Right: page template palette ── */}
        <aside className="book-editor-palette">
          <div className="section-title">{picking === 'cover' ? 'Titelseite wählen' : picking === 'back' ? 'Rückseite wählen' : 'Seitenvorlagen'}</div>
          <p className="book-editor-muted" style={{ marginTop: 0 }}>
            {picking === 'cover'
              ? 'Klick setzt die Titelseite.'
              : picking === 'back'
                ? 'Klick setzt die Vorlage der Rückseite (z. B. „Rückseite“).'
                : 'Klick fügt die Vorlage als „automatisch“ hinzu.'}
          </p>
          <div className="book-editor-filter">
            <button className={`btn ${paletteFilter === 'all' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setPaletteFilter('all')}>
              Alle
            </button>
            <button className={`btn ${paletteFilter === 'own' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setPaletteFilter('own')}>
              Eigene ({customTemplates.length})
            </button>
          </div>
          <div className="book-editor-palette-grid">
            {palette.map((t) => (
              <button
                key={t.id}
                className={`book-editor-palette-item ${(picking === 'cover' && t.id === draft.coverTemplateId) || (picking === 'back' && t.id === draft.backCoverTemplateId) ? 'selected' : ''}`}
                data-testid="book-template-palette-item"
                title={t.name}
                onClick={() => onPaletteClick(t)}
              >
                <PageTemplatePreview template={t} {...thumb(80)} />
                <span>
                  {ownIds.has(t.id) && '★ '}
                  {t.name}
                </span>
              </button>
            ))}
            {palette.length === 0 && <p className="book-editor-muted">Noch keine eigenen Seitenvorlagen.</p>}
          </div>
        </aside>
      </div>
    </div>
  );
}
