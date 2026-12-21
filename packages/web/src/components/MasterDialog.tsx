import { useEffect, useState } from 'react';
import {
  BUNDLED_FONTS,
  DEFAULT_FONT_FAMILY,
  firstPageSide,
  masterByRange,
  masterFor,
  MASTER_FONT_SIZE_PT,
  MAX_MASTER_FADE,
  MAX_MASTERS,
  pageBackground,
  selectionToPageIndex,
  sizeToMm,
  spreadFor,
  type BookProject,
  type MasterPage,
  type MasterText,
  type MasterTextAlign,
  type MasterTextPosition,
} from '@memoryink/core';
import { useAppStore } from '../store';
import { MasterLayer } from './MasterLayer';
import { VirtualImageGrid } from './VirtualImageGrid';

/** Which pages of the book a master is on, e.g. „Seiten 3–70“ */
function rangeLabel(m: MasterPage): string {
  if (m.from === undefined) return 'nur ausgewählte Seiten';
  if (m.to === undefined) return m.from === 1 ? 'alle Seiten' : `ab Seite ${m.from}`;
  return m.from === m.to ? `Seite ${m.from}` : `Seiten ${m.from}–${m.to}`;
}

/** Master of the selected content page: automatic (by range), none or a certain one */
export function PageMasterSelect() {
  const project = useAppStore((s) => s.project);
  const selected = useAppStore((s) => s.selectedPageIndex);
  const setPageMaster = useAppStore((s) => s.setPageMaster);
  const setOpen = useAppStore((s) => s.setMasterDialogOpen);
  const pageIndex = selectionToPageIndex(selected);
  const page = project?.pages[pageIndex];
  if (!project || pageIndex < 0 || !page) return null;
  const masters = project.masters ?? [];
  const automatic = masterByRange(masters, pageIndex + 1);
  const known = page.masterId && masters.some((m) => m.id === page.masterId);

  return (
    <div className="page-master">
      {masters.length > 0 && (
        <label className="page-master-select">
          Masterseite
          <select
            data-testid="page-master"
            value={page.masterId === null ? 'none' : known ? `id:${page.masterId}` : 'auto'}
            onChange={(e) => {
              const v = e.target.value;
              setPageMaster(pageIndex, v === 'auto' ? undefined : v === 'none' ? null : v.slice(3));
            }}
          >
            <option value="auto">Automatisch ({automatic?.name ?? 'keine'})</option>
            <option value="none">Keine auf dieser Seite</option>
            {masters.map((m) => (
              <option key={m.id} value={`id:${m.id}`}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <button
        type="button"
        className="btn btn-secondary"
        data-testid="open-masters"
        onClick={() => setOpen(true)}
        title="Hintergrund, Seitenzahl und Buchtitel für viele Seiten auf einmal"
      >
        Masterseiten …
      </button>
    </div>
  );
}

export function MasterDialog() {
  const open = useAppStore((s) => s.masterDialogOpen);
  const project = useAppStore((s) => s.project);
  return open && project ? <Dialog project={project} /> : null;
}

function Dialog({ project }: { project: BookProject }) {
  const setOpen = useAppStore((s) => s.setMasterDialogOpen);
  const addMaster = useAppStore((s) => s.addMaster);
  const selectedPage = useAppStore((s) => s.selectedPageIndex);
  const masters = project.masters ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(() => masterFor(project, selectedPage)?.id ?? null);
  const master = masters.find((m) => m.id === selectedId) ?? masters[0];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      setOpen(false);
    };
  }, [setOpen]);

  return (
    <div className="modal-backdrop" onClick={() => setOpen(false)}>
      <div
        className="card modal-card master-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="master-title"
        data-testid="master-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="master-head">
          <h3 id="master-title">Masterseiten</h3>
          <button type="button" className="btn btn-primary" data-testid="master-close" onClick={() => setOpen(false)}>
            Fertig
          </button>
        </div>
        <p className="sidebar-hint">
          Hintergrund, Seitenzahl und Buchtitel für viele Seiten auf einmal. Einzelne Seiten nimmst du rechts neben der Seite
          unter „Masterseite“ aus.
        </p>
        <div className="master-list" role="group" aria-label="Masterseiten">
          {masters.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`master-tab${m.id === master?.id ? ' active' : ''}`}
              aria-pressed={m.id === master?.id}
              data-testid="master-tab"
              onClick={() => setSelectedId(m.id)}
            >
              <strong>{m.name}</strong>
              <span>{rangeLabel(m)}</span>
            </button>
          ))}
          <button
            type="button"
            className="btn btn-secondary"
            data-testid="master-add"
            disabled={masters.length >= MAX_MASTERS}
            onClick={() => setSelectedId(addMaster())}
          >
            + Neue Masterseite
          </button>
        </div>
        {master && <MasterForm key={master.id} project={project} master={master} />}
      </div>
    </div>
  );
}

function MasterForm({ project, master }: { project: BookProject; master: MasterPage }) {
  const updateMaster = useAppStore((s) => s.updateMaster);
  const deleteMaster = useAppStore((s) => s.deleteMaster);
  const [picking, setPicking] = useState(false);
  const update = (changes: Partial<Omit<MasterPage, 'id'>>) => updateMaster(master.id, changes);
  const count = Math.max(1, project.pages.length);
  const mode = master.from === undefined ? 'chosen' : master.from === 1 && master.to === undefined ? 'all' : 'range';
  const [range, setRange] = useState(mode === 'range');
  const image = project.images.find((i) => i.id === master.backgroundImageId);
  const fade = master.backgroundFade ?? 0;
  const pageNo = (value: string) => {
    const n = Math.round(Number(value));
    return value.trim() !== '' && n >= 1 ? n : undefined;
  };
  const overlaps = (project.masters ?? []).some(
    (m) => m.id !== master.id && m.from !== undefined && master.from !== undefined && m.from <= (master.to ?? Infinity) && master.from <= (m.to ?? Infinity),
  );

  return (
    <div className="master-form">
      <div className="master-fields">
        <label className="master-field">
          Name
          <input
            type="text"
            data-testid="master-name"
            maxLength={100}
            value={master.name}
            onChange={(e) => update({ name: e.target.value })}
          />
        </label>

        <fieldset>
          <legend>Gilt für</legend>
          <select
            data-testid="master-range"
            aria-label="Gilt für"
            value={mode === 'chosen' ? 'chosen' : range ? 'range' : mode}
            onChange={(e) => {
              const v = e.target.value;
              setRange(v === 'range');
              if (v === 'chosen') update({ from: undefined, to: undefined });
              else if (v === 'all') update({ from: 1, to: undefined });
              else update({ from: master.from ?? 1, to: master.to });
            }}
          >
            <option value="all">Alle Seiten</option>
            <option value="range">Seiten von … bis …</option>
            <option value="chosen">Nur einzeln ausgewählte Seiten</option>
          </select>
          {mode !== 'chosen' && (range || mode === 'range') && (
            <div className="master-row">
              <label>
                von Seite
                <input
                  type="number"
                  min={1}
                  max={count}
                  data-testid="master-from"
                  value={master.from ?? 1}
                  onChange={(e) => {
                    const from = pageNo(e.target.value);
                    if (from) update({ from, to: master.to !== undefined ? Math.max(from, master.to) : undefined });
                  }}
                />
              </label>
              <label>
                bis Seite
                <input
                  type="number"
                  min={master.from ?? 1}
                  data-testid="master-to"
                  placeholder="Ende"
                  value={master.to ?? ''}
                  onChange={(e) => update({ to: pageNo(e.target.value) })}
                  onBlur={() => {
                    // typed digit by digit: check the order when done
                    if (master.to !== undefined && master.to < (master.from ?? 1)) update({ to: master.from ?? 1 });
                  }}
                />
              </label>
            </div>
          )}
          {overlaps && (
            <p className="sidebar-hint" data-testid="master-overlap">
              Überschneidet sich mit einer anderen Masterseite: Auf gemeinsamen Seiten gilt die weiter hinten in der Liste.
            </p>
          )}
        </fieldset>

        <fieldset>
          <legend>Hintergrund</legend>
          <div className="master-row">
            <label className="master-check">
              <input
                type="checkbox"
                data-testid="master-color-on"
                checked={master.background !== undefined}
                onChange={(e) => update({ background: e.target.checked ? '#f5f0e6' : undefined })}
              />
              Farbe
            </label>
            {master.background !== undefined && (
              <input
                type="color"
                aria-label="Hintergrundfarbe"
                data-testid="master-color"
                value={master.background}
                onChange={(e) => update({ background: e.target.value })}
              />
            )}
          </div>
          <div className="master-row">
            <button type="button" className="btn btn-secondary" data-testid="master-pick-image" onClick={() => setPicking(!picking)} aria-expanded={picking}>
              {image ? 'Bild ändern' : 'Bild wählen'}
            </button>
            {image && (
              <button
                type="button"
                className="btn btn-secondary"
                data-testid="master-remove-image"
                onClick={() => update({ backgroundImageId: undefined, backgroundFade: undefined })}
              >
                Bild entfernen
              </button>
            )}
          </div>
          {picking && (
            <div className="master-images" data-testid="master-images">
              {project.images.length === 0 && <p className="sidebar-hint">Noch keine Fotos im Projekt.</p>}
              <VirtualImageGrid
                images={project.images}
                pickedId={master.backgroundImageId}
                onPick={(id) => {
                  // photos are too strong below texts: start lightened
                  update({ backgroundImageId: id, backgroundFade: master.backgroundFade ?? 70 });
                  setPicking(false);
                }}
              />
            </div>
          )}
          {image && (
            <label className="master-field">
              Aufhellen: {fade} %
              <input
                type="range"
                min={0}
                max={MAX_MASTER_FADE}
                step={5}
                data-testid="master-fade"
                value={fade}
                onChange={(e) => update({ backgroundFade: Number(e.target.value) })}
              />
            </label>
          )}
        </fieldset>

        <TextFields
          legend="Seitenzahl"
          testId="master-number"
          value={master.pageNumber}
          initial={{ position: 'bottom', align: 'outer' }}
          onChange={(pageNumber) => update({ pageNumber })}
        />
        <TextFields
          legend="Buchtitel"
          testId="master-booktitle"
          value={master.bookTitle}
          initial={{ position: 'top', align: 'center' }}
          onChange={(bookTitle) => update({ bookTitle })}
        >
          {master.bookTitle && (
            <label className="master-field">
              Text
              <input
                type="text"
                maxLength={300}
                data-testid="master-title-text"
                placeholder={project.name}
                value={master.bookTitle.text ?? ''}
                onChange={(e) => {
                  const { text: _old, ...rest } = master.bookTitle!;
                  update({ bookTitle: e.target.value ? { ...rest, text: e.target.value } : rest });
                }}
              />
            </label>
          )}
        </TextFields>

        <button
          type="button"
          className="btn btn-secondary"
          style={{ color: 'var(--color-danger)' }}
          data-testid="master-delete"
          onClick={() => deleteMaster(master.id)}
          title="Strg+Z holt sie zurück"
        >
          Masterseite löschen
        </button>
      </div>
      <MasterPreview project={project} master={master} />
    </div>
  );
}

function TextFields<T extends MasterText>({
  legend,
  testId,
  value,
  initial,
  onChange,
  children,
}: {
  legend: string;
  testId: string;
  value: T | undefined;
  initial: T;
  onChange: (value: T | undefined) => void;
  children?: React.ReactNode;
}) {
  return (
    <fieldset>
      <legend>
        <label className="master-check">
          <input type="checkbox" data-testid={testId} checked={!!value} onChange={(e) => onChange(e.target.checked ? initial : undefined)} />
          {legend}
        </label>
      </legend>
      {value && (
        <>
          {children}
          <div className="master-row">
            <label>
              Höhe
              <select
                data-testid={`${testId}-position`}
                value={value.position}
                onChange={(e) => onChange({ ...value, position: e.target.value as MasterTextPosition })}
              >
                <option value="top">oben</option>
                <option value="bottom">unten</option>
              </select>
            </label>
            <label>
              Seite
              <select
                data-testid={`${testId}-align`}
                value={value.align}
                onChange={(e) => onChange({ ...value, align: e.target.value as MasterTextAlign })}
              >
                <option value="outer">außen</option>
                <option value="center">Mitte</option>
                <option value="inner">innen</option>
              </select>
            </label>
            <label>
              Größe
              <select
                data-testid={`${testId}-size`}
                value={value.fontSize ?? MASTER_FONT_SIZE_PT}
                onChange={(e) => onChange({ ...value, fontSize: Number(e.target.value) })}
              >
                {[7, 8, 9, 10, 11, 12, 14, 16, 18].map((s) => (
                  <option key={s} value={s}>
                    {s} pt
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="master-row">
            <label style={{ flex: 2 }}>
              Schrift
              <select value={value.fontFamily ?? DEFAULT_FONT_FAMILY} onChange={(e) => onChange({ ...value, fontFamily: e.target.value })}>
                {BUNDLED_FONTS.map((f) => (
                  <option key={f.family} value={f.family}>
                    {f.family}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Farbe
              <input type="color" value={value.color ?? '#000000'} onChange={(e) => onChange({ ...value, color: e.target.value })} />
            </label>
          </div>
        </>
      )}
    </fieldset>
  );
}

/** Two facing empty pages with the master */
function MasterPreview({ project, master }: { project: BookProject; master: MasterPage }) {
  const { width, height } = sizeToMm(project.size);
  // the first full spread of the range, so the sides are those of the book
  const from = (master.from ?? 1) + 1;
  const spread = spreadFor(from, Math.max(project.pages.length, from + 1), firstPageSide(project));
  return (
    <div className="master-preview">
      <div className="master-preview-spread" data-testid="master-preview">
        {[spread.left, spread.right].map(
          (n) =>
            n !== null && (
              <div
                key={n}
                className="master-preview-page"
                style={{ aspectRatio: `${width} / ${height}`, background: pageBackground(undefined, undefined, master) }}
              >
                <MasterLayer project={project} master={master} pageNumber={n} />
              </div>
            ),
        )}
      </div>
      <p className="sidebar-hint">
        Vorschau ohne Fotos. Liegt auf einer Seite ein Foto über der Seitenzahl oder dem Titel, entfallen sie dort.
      </p>
    </div>
  );
}
