import { useEffect, useMemo, useState } from 'react';
import { PageMasterSelect } from './MasterDialog';
import { COVER_PAGE_INDEX, getPageAt, layoutsFor, placedImageIds, selectionToPageIndex } from '@memoryink/core';
import { freeImageSlotCount } from '@memoryink/layout-engine';
import { useAppStore } from '../store';
import { VirtualImageGrid } from './VirtualImageGrid';
import { PageTemplatePreview } from './PageTemplatePreview';

/**
 * Right sidebar of the editor: photos and the page layout. On tablets (769–1024 px) it is a
 * drawer opened from the editor bar.
 */
export function ImageSidebar() {
  const project = useAppStore((s) => s.project);
  const drawerOpen = useAppStore((s) => s.imageDrawerOpen);
  const setDrawerOpen = useAppStore((s) => s.setImageDrawerOpen);
  if (!project) return null;

  return (
    <aside className={`sidebar sidebar-right${drawerOpen ? ' drawer-open' : ''}`} data-testid="image-sidebar">
      <button
        type="button"
        className="btn btn-secondary drawer-close"
        onClick={() => setDrawerOpen(false)}
        aria-label="Fotos und Layout schließen"
      >
        ✕
      </button>
      {/* tablet drawer: make room for the tap on the slot */}
      <ImagePanel onPicked={(placed) => !placed && setDrawerOpen(false)} />
      <div style={{ marginTop: 'var(--spacing-lg)' }}>
        <LayoutPanel />
      </div>
    </aside>
  );
}

/**
 * Photos of the project: the tray „Zum Einsetzen“, the available and the used ones. Drag a photo
 * onto an image slot — or tap it and then the slot (touch).
 */
export function ImagePanel({ onPicked }: { onPicked?: (placed: boolean) => void }) {
  const project = useAppStore((s) => s.project);
  const clearPendingImages = useAppStore((s) => s.clearPendingImages);
  const pickImage = useAppStore((s) => s.pickImage);
  const placing = useAppStore((s) => s.placing);
  const setPlacing = useAppStore((s) => s.setPlacing);
  const removeImages = useAppStore((s) => s.removeImages);

  if (!project) return null;

  const remove = (imageId: string) => removeImages([imageId]);
  // placed photos also leave their pages: ask first (undo also works)
  const removePlaced = (imageId: string) => {
    if (window.confirm('Das Foto ist im Buch platziert. Aus dem Projekt und von den Seiten entfernen?')) remove(imageId);
  };

  const pickedId = placing?.kind === 'image' ? placing.imageId : null;
  const pick = (imageId: string) => {
    // a second tap on the picked photo puts it back
    if (pickedId === imageId) {
      setPlacing(null);
      return;
    }
    // not `onPicked?.(pickImage(…))`: without a callback that would skip the pick itself
    const placed = pickImage(imageId);
    onPicked?.(placed);
  };

  // taken off a page and not placed again: their own tray, so they are not forgotten (another
  // page may still show the photo, e.g. one of the cover)
  const pendingImages = project.images.filter((img) => img.pending);
  const unusedImages = project.images.filter((img) => !img.used && !img.pending);
  const usedImages = project.images.filter((img) => img.used);
  const hint = (
    <>
      <span className="hint-fine">Bild auf einen Bildplatz der Seite ziehen oder anklicken und dann den Platz wählen.</span>
      <span className="hint-coarse">Foto antippen, dann den Bildplatz auf der Seite antippen.</span>
    </>
  );

  return (
    <div className="image-panel">
      {pendingImages.length > 0 && (
        <section className="image-tray" data-testid="image-tray" aria-label="Zum Einsetzen">
          <div className="image-tray-head">
            <span className="section-title image-tray-title">Zum Einsetzen ({pendingImages.length})</span>
            <button
              type="button"
              className="btn btn-secondary image-tray-clear"
              data-testid="image-tray-clear"
              onClick={() => clearPendingImages()}
              title="Fotos ohne Einsetzen zu den verfügbaren Bildern zurücklegen"
            >
              Zurücklegen
            </button>
          </div>
          <p className="sidebar-hint">Von einer Seite genommen — auf einen Bildplatz ziehen oder antippen.</p>
          <VirtualImageGrid
            images={pendingImages}
            maxVisible={30}
            draggable
            onPick={pick}
            pickedId={pickedId}
            onRemove={(id) => (pendingImages.find((img) => img.id === id)?.used ? removePlaced(id) : remove(id))}
          />
        </section>
      )}

      <DistributePanel />

      {/* Photos first: placing them on the page is the main editing action */}
      <div className="section-title">Verfügbare Bilder ({unusedImages.length})</div>
      <p className="sidebar-hint">{hint}</p>
      <VirtualImageGrid images={unusedImages} maxVisible={30} draggable onPick={pick} pickedId={pickedId} onRemove={remove} />

      {usedImages.length > 0 && (
        <>
          <div className="section-title" style={{ marginTop: 'var(--spacing-lg)' }}>
            Verwendet ({usedImages.length})
          </div>
          <VirtualImageGrid
            images={usedImages}
            thumbnailClassName="image-thumbnail used"
            maxVisible={12}
            draggable
            onPick={pick}
            pickedId={pickedId}
            onRemove={removePlaced}
          />
        </>
      )}
    </div>
  );
}

/**
 * Automatic placement: fill free slots (page / book) with photos not in the book, reflow the
 * photos from the selected page on, append pages for the photos not in the book.
 */
export function DistributePanel() {
  const project = useAppStore((s) => s.project);
  const pageTemplates = useAppStore((s) => s.pageTemplates);
  const selectedPageIndex = useAppStore((s) => s.selectedPageIndex);
  const fillEmptySlots = useAppStore((s) => s.fillEmptySlots);
  const reflowFromPage = useAppStore((s) => s.reflowFromPage);
  const appendUnusedImages = useAppStore((s) => s.appendUnusedImages);
  const applyChapters = useAppStore((s) => s.applyChapters);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), 4000);
    return () => clearTimeout(timer);
  }, [message]);

  const counts = useMemo(() => {
    if (!project) return null;
    const byId = new Map(pageTemplates.map((t) => [t.id, t]));
    const imagesById = new Map(project.images.map((img) => [img.id, img]));
    const placed = placedImageIds(project, pageTemplates);
    const free = (page: typeof project.cover | undefined) => {
      const template = page && byId.get(page.templateId);
      return page && template ? Math.max(0, freeImageSlotCount(page, template, imagesById)) : 0;
    };
    return {
      notInBook: project.images.filter((img) => !placed.has(img.id)).length,
      // the tray can hold photos another page still shows
      placeable: project.images.filter((img) => img.pending || !placed.has(img.id)).length,
      freeOnPage: free(getPageAt(project, selectionToPageIndex(selectedPageIndex))),
      freeInBook: project.pages.reduce((sum, page) => sum + free(page), 0),
      chapters: new Set(project.pages.flatMap((p) => (p.chapterId ? [p.chapterId] : []))).size,
    };
  }, [project, pageTemplates, selectedPageIndex]);

  if (!project || !counts) return null;
  const pageIndex = selectionToPageIndex(selectedPageIndex);
  const isContentPage = pageIndex >= 0;
  const placedMessage = (n: number) =>
    n === 0 ? 'Keine passenden Fotos gefunden.' : n === 1 ? '1 Foto eingesetzt.' : `${n} Fotos eingesetzt.`;

  return (
    <section className="distribute-panel" data-testid="distribute-panel" aria-label="Fotos verteilen">
      <div className="section-title">Automatisch verteilen</div>
      <div className="distribute-actions">
        <button
          type="button"
          className="btn btn-secondary"
          data-testid="fill-page"
          disabled={counts.freeOnPage === 0 || counts.placeable === 0}
          onClick={() => setMessage(placedMessage(fillEmptySlots({ pageIndex })))}
          title="Freie Bildplätze dieser Seite mit Fotos füllen, die noch nicht im Buch sind – zuerst „Zum Einsetzen“, zeitlich passend zur Seite"
        >
          Leere Plätze füllen{counts.freeOnPage > 0 ? ` (${counts.freeOnPage})` : ''}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          data-testid="fill-book"
          disabled={counts.freeInBook === 0 || counts.placeable === 0}
          onClick={() => setMessage(placedMessage(fillEmptySlots('book')))}
          title="Alle freien Bildplätze im Buch mit Fotos füllen, die noch nicht im Buch sind"
        >
          … im ganzen Buch{counts.freeInBook > 0 ? ` (${counts.freeInBook})` : ''}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          data-testid="reflow-from-page"
          disabled={!isContentPage}
          onClick={() => {
            reflowFromPage(pageIndex);
            setMessage('Ab dieser Seite neu verteilt – Rückgängig stellt den alten Stand wieder her.');
          }}
          title="Die Fotos ab dieser Seite (und „Zum Einsetzen“) chronologisch neu auf die Layouts verteilen; übrige Fotos bekommen neue Seiten"
        >
          Ab hier neu verteilen
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          data-testid="append-unused"
          disabled={counts.notInBook === 0}
          onClick={() => {
            const n = appendUnusedImages();
            setMessage(n === 1 ? '1 neue Seite angehängt.' : `${n} neue Seiten angehängt.`);
          }}
          title={
            counts.chapters > 0
              ? 'Für alle Fotos, die noch nicht im Buch sind, neue Seiten am Ende des zeitlich passenden Kapitels einfügen'
              : 'Für alle Fotos, die noch nicht im Buch sind, neue Seiten mit passenden Layouts anhängen'
          }
        >
          Unbenutzte anhängen{counts.notInBook > 0 ? ` (${counts.notInBook})` : ''}
        </button>
      </div>
      <div className="section-title distribute-subtitle">
        Kapitel{counts.chapters > 0 ? ` (${counts.chapters})` : ''}
      </div>
      <div className="distribute-actions">
        {(
          [
            ['day', 'Nach Tag', 'ein Kapitel pro Aufnahmetag'],
            ['place', 'Nach Ort', 'neues Kapitel ab ~25 km Entfernung (GPS)'],
          ] as const
        ).map(([mode, label, hint]) => (
          <button
            key={mode}
            type="button"
            className="btn btn-secondary"
            data-testid={`chapters-${mode}`}
            onClick={() => {
              const n = applyChapters(mode);
              setMessage(`${n === 1 ? '1 Kapitel' : `${n} Kapitel`} angelegt – Rückgängig stellt den alten Stand wieder her.`);
            }}
            title={`Buch in Kapitel gliedern (${hint}): die Seiten nach der Titelseite werden mit Kapitel-Auftaktseiten neu aufgebaut`}
          >
            {label}
          </button>
        ))}
        {counts.chapters > 0 && (
          <button
            type="button"
            className="btn btn-secondary"
            data-testid="chapters-dissolve"
            onClick={() => {
              applyChapters(null);
              setMessage('Kapitel aufgelöst – die Seiten bleiben, Fotos werden wieder über Kapitelgrenzen verteilt.');
            }}
            title="Die Kapitel-Zuordnung der Seiten entfernen; Seiten und Titel bleiben"
          >
            Kapitel auflösen
          </button>
        )}
      </div>
      <p className="sidebar-hint distribute-message" role="status" aria-live="polite">
        {message}
      </p>
    </section>
  );
}

/** Layout of the selected page: switch the page template, edit it or design a new one */
export function LayoutPanel() {
  const { project, pageTemplates, builtInPageTemplates, selectedPageIndex, changePageTemplate, openTemplateEditor, setCoverSpread } = useAppStore();
  if (!project) return null;

  const pageIndex = selectionToPageIndex(selectedPageIndex);
  const currentPage = getPageAt(project, pageIndex);

  // layouts with exactly as many image slots as the page has photos are marked
  const pagePhotos = currentPage
    ? new Set(
        currentPage.content.flatMap((c) =>
          c.type === 'image' && c.imageId && pageTemplates.find((t) => t.id === currentPage.templateId)?.slots.some((sl) => sl.id === c.slotId && sl.type === 'image')
            ? [c.imageId]
            : [],
        ),
      ).size
    : 0;

  const isCover = pageIndex === COVER_PAGE_INDEX;
  const surface = isCover && project.coverSpread === true;
  // surface layouts only for the cover in that mode, never for pages
  const layouts = layoutsFor(pageTemplates, project, pageIndex);

  // Template previews in the book's proportions (the cover surface: about 2 pages + spine)
  const previewW = 60;
  const previewH = Math.round((previewW * project.size.height) / (surface ? 2.05 * project.size.width : project.size.width));

  return (
    <div className="layout-panel">
      <div className="section-title">{surface ? 'Umschlag-Layout' : 'Seiten-Layout'}</div>
      {isCover && (
        <label className="cover-surface-toggle" data-testid="cover-spread-toggle">
          <input type="checkbox" checked={surface} onChange={(e) => setCoverSpread(e.target.checked)} />
          <span>
            Umschlag als eine Fläche
            <span className="sidebar-hint" style={{ display: 'block' }}>
              Rückseite, Buchrücken und Vorderseite gemeinsam gestalten, z. B. mit einem Panoramafoto.
            </span>
          </span>
        </label>
      )}
      <PageMasterSelect />
      <p className="sidebar-hint">
        Zahl = Bildplätze{pagePhotos > 0 ? `; grün umrandet passt genau zu den ${pagePhotos === 1 ? 'einem Foto' : `${pagePhotos} Fotos`} dieser Seite` : ''}.
        Beim Wechsel werden freie Plätze automatisch gefüllt, überzählige Fotos kommen nach „Zum Einsetzen“.
      </p>
      <div className="template-grid template-grid-compact">
        {layouts.map((template) => {
          const own = !builtInPageTemplates.some((t) => t.id === template.id);
          const selected = currentPage?.templateId === template.id;
          const slots = template.slots.filter((sl) => sl.type === 'image').length;
          const fits = !selected && pagePhotos > 0 && slots === pagePhotos;
          return (
            <div
              key={template.id}
              className={`template-card ${selected ? 'selected' : ''} ${own ? 'template-card-own' : ''} ${fits ? 'template-card-fits' : ''}`}
              data-testid={own ? 'own-template-card' : undefined}
              data-template-id={template.id}
              data-fits={fits || undefined}
              onClick={() => changePageTemplate(pageIndex, template.id)}
              title={own ? `${template.name} (eigene Vorlage)` : template.name}
            >
              <PageTemplatePreview template={template} width={previewW} height={previewH} fluid />
              <span className="template-slot-count" title={slots === 1 ? '1 Bildplatz' : `${slots} Bildplätze`} aria-hidden="true">
                {slots}
              </span>
            </div>
          );
        })}
      </div>
      <div className="sidebar-actions" style={{ display: 'flex', gap: 'var(--spacing-xs)', marginTop: 'var(--spacing-sm)' }}>
        <button
          className="btn btn-secondary"
          style={{ flex: 1, fontSize: '0.8rem' }}
          data-testid="edit-page-template"
          disabled={!currentPage}
          onClick={() => openTemplateEditor(currentPage?.templateId ?? null)}
          title="Layout dieser Seite im Vorlagen-Editor anpassen (eingebaute Layouts als Kopie)"
        >
          Layout anpassen…
        </button>
        <button
          className="btn btn-secondary"
          style={{ fontSize: '0.8rem' }}
          onClick={() => openTemplateEditor(null)}
          title="Neue eigene Vorlage entwerfen"
        >
          + Neu
        </button>
      </div>
    </div>
  );
}
