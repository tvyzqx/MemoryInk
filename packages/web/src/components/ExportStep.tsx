import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../store';
import {
  coverGeometryFor,
  coverSpecFor,
  exportSettingsForPreset,
  effectiveMargins,
  firstPageSide,
  CROP_MARK_SLUG_MM,
  issueKey,
  sizeToMm,
  partitionIgnored,
  preflightProject,
  PAPER_STOCKS,
  PRINT_SERVICE_PRESETS,
  type PaperStock,
  type PdfXConformance,
  type PreflightIssue,
} from '@memoryink/core';
import {
  exportProject,
  exportProjectOnServer,
  usedImageIds,
  fetchExportCapabilities,
  getDownloadUrl,
  type ExportCapabilities,
  ExportCancelledError,
  ExportError,
  type ExportProgress,
  type ExportResult,
} from '../api/export';
import { AuthRequiredError, getSession, logout, type AuthMode, type SessionInfo } from '../api/client';
import { LoginDialog } from './LoginDialog';
import { useSyncStore, syncNow, ensureOriginals } from '../sync/runtime';
import {
  exportPlaceFor,
  exportProjectLocally,
  localExportSupported,
  readExportPlace,
  revokeLocalResult,
  storeExportPlace,
  type ExportPlace,
} from '../export/local-export';
import { estimateExportMs, formatDuration, recordExportDuration, type ExportKind } from '../utils/export-timing';

const selectStyle = {
  width: '100%',
  padding: 'var(--spacing-sm)',
  borderRadius: 'var(--radius-md)',
  border: '1px solid var(--color-border)',
} as const;

const hintStyle = {
  fontSize: '0.75rem',
  color: 'var(--color-text-muted)',
  marginTop: 'var(--spacing-xs)',
} as const;

const FORMATS: { label: string; conformance: PdfXConformance; hint: string }[] = [
  { label: 'PDF (RGB)', conformance: 'none', hint: 'Standard-PDF in sRGB — von Fotobuch-Diensten wie Pixum, CEWE oder dm erwartet.' },
  {
    label: 'PDF/X-1a',
    conformance: 'PDF/X-1a:2001',
    hint: 'CMYK, ohne Transparenzen, Schriften eingebettet, OutputIntent — Standard für Offset-Druckereien.',
  },
  {
    label: 'PDF/X-3',
    conformance: 'PDF/X-3:2002',
    hint: 'CMYK mit OutputIntent (ICC) — von den meisten Druckereien akzeptiert.',
  },
  {
    label: 'PDF/X-4',
    conformance: 'PDF/X-4:2010',
    hint: 'CMYK mit OutputIntent, Transparenzen bleiben erhalten (PDF 1.6) — aktueller Standard vieler Druckereien.',
  },
];

/** Extra hint about what the export server can actually produce */
function capabilityHint(conformance: PdfXConformance, caps: ExportCapabilities | null): string | null {
  if (!caps || conformance === 'none') return null;
  if (!caps.cmyk) {
    return 'Auf dem Export-Server ist kein Ghostscript (oder kein CMYK-Profil) verfügbar — es wird ein RGB-PDF erzeugt.';
  }
  if (conformance === 'PDF/X-4:2010' && !caps.pdfx4) {
    return `Der Export-Server (Ghostscript ${caps.ghostscript}) kann PDF/X-4 erst ab Ghostscript 10.05 — es wird PDF/X-3 erzeugt.`;
  }
  if (!caps.fogra39) {
    return 'Auf dem Export-Server fehlt das Fogra39-Profil — es wird ein generisches CMYK-Profil verwendet.';
  }
  return null;
}

const SEVERITY_LABEL: Record<PreflightIssue['severity'], string> = {
  error: 'Fehler',
  warning: 'Warnung',
  info: 'Hinweis',
};

const SEVERITY_COLOR: Record<PreflightIssue['severity'], string> = {
  error: '#c0392b',
  warning: '#b9770e',
  info: 'var(--color-text-muted)',
};

/** From here on a phone may run out of memory (iOS closes the page) */
const LARGE_BOOK_PAGES = 60;

const PART_LABEL = { cover: 'Umschlag', content: 'Innenteil', proof: 'Korrekturabzug' } as const;

function progressLabel(p: ExportProgress | null): string {
  if (!p) return 'Exportiere…';
  switch (p.phase) {
    case 'sync':
      return 'Mit der Cloud abgleichen…';
    case 'upload':
      return p.total > 0 ? `Bilder hochladen (${p.done}/${p.total})…` : 'Hochladen…';
    case 'load':
      return 'Ghostscript wird geladen…';
    case 'images':
      return p.total > 0 ? `Bilder werden vorbereitet (${p.done}/${p.total})…` : 'Seiten werden gesetzt…';
    case 'queued':
      return p.position > 1 ? `In der Warteschlange (Platz ${p.position})…` : 'In der Warteschlange…';
    case 'render':
      if (!p.step) return 'PDF wird erzeugt…';
      if (p.step.step === 'layout') return 'Seiten werden gesetzt…';
      if (p.step.step === 'render') return `${PART_LABEL[p.step.part]} wird gerendert…`;
      return `${PART_LABEL[p.step.part]} wird für den Druck umgewandelt…`;
  }
}

/** Group identical issue codes so 40 low-DPI warnings don't flood the UI */
function groupIssues(issues: PreflightIssue[]) {
  const groups = new Map<string, { issue: PreflightIssue; count: number; pages: (number | 'cover')[]; all: PreflightIssue[] }>();
  for (const issue of issues) {
    // Same code + same message (without the page prefix) → one line
    const key = `${issue.severity}:${issue.code}:${issue.message.replace(/^(Seite \d+|Cover|Rückseite|Umschlag): /, '')}`;
    const g = groups.get(key);
    if (g) {
      g.count++;
      g.all.push(issue);
      if (issue.page !== undefined) g.pages.push(issue.page);
    } else {
      groups.set(key, { issue, count: 1, pages: issue.page !== undefined ? [issue.page] : [], all: [issue] });
    }
  }
  const order = { error: 0, warning: 1, info: 2 };
  return [...groups.values()].sort((a, b) => order[a.issue.severity] - order[b.issue.severity]);
}

function formatPages(pages: (number | 'cover')[]): string {
  const unique = [...new Set(pages)];
  const labels = unique.map((p) => (p === 'cover' ? 'Cover' : `S. ${p}`));
  return labels.length > 8 ? `${labels.slice(0, 8).join(', ')} …` : labels.join(', ');
}

export function ExportStep() {
  const { project, exportSettings, setExportSettings, setStep, pageTemplates } = useAppStore();
  const setProjectBleed = useAppStore((s) => s.setProjectBleed);
  const setPageSides = useAppStore((s) => s.setPageSides);
  const setBindingBleed = useAppStore((s) => s.setBindingBleed);
  const setSelectedPageIndex = useAppStore((s) => s.setSelectedPageIndex);
  const setActiveSlotId = useAppStore((s) => s.setActiveSlotId);
  const ignoreIssues = useAppStore((s) => s.ignoreIssues);
  const restoreIgnoredIssues = useAppStore((s) => s.restoreIgnoredIssues);
  const [showIgnored, setShowIgnored] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  /** Running export: start time, expected duration, kind, cancel */
  const [running, setRunning] = useState<{ startedAt: number; estimateMs: number | null; kind: ExportKind } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [cancelled, setCancelled] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  // object URLs of an export made on this device: free them with the next result and on leaving
  useEffect(() => () => revokeLocalResult(result), [result]);
  /** Where the PDF is made */
  const [chosenPlace, setChosenPlace] = useState<ExportPlace | null>(readExportPlace);
  const place = exportPlaceFor(chosenPlace);
  const onDevice = place === 'device';
  const [error, setError] = useState<string | null>(null);
  const [errorIssues, setErrorIssues] = useState<PreflightIssue[]>([]);
  /** The last request was a proof (continues after a login) */
  const pendingProof = useRef(false);

  const preset = PRINT_SERVICE_PRESETS.find((p) => p.id === exportSettings.printServiceId);
  const [capabilities, setCapabilities] = useState<ExportCapabilities | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchExportCapabilities().then((c) => {
      if (!cancelled) setCapabilities(c);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Login (MEMORYINK_AUTH=token|proxy on the export server)
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [loginMode, setLoginMode] = useState<AuthMode | null>(null);
  useEffect(() => {
    let cancelled = false;
    getSession().then((s) => {
      if (!cancelled) setSession(s);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  /** CMYK or PDF/X (the proof is always RGB) */
  const wantsCmyk = exportSettings.colorProfile === 'CMYK' || (exportSettings.pdfXConformance ?? 'none') !== 'none';
  const needsLogin = session !== null && session.authMode !== 'none' && !session.authenticated;

  const coverSpec = coverSpecFor(exportSettings, preset);
  const { paperStock, coverType } = coverSpec;

  const cover = useMemo(() => (project ? coverGeometryFor(project, exportSettings) : null), [project, exportSettings]);

  // Live check without rendering (same rules as the export, image resolution from the metadata)
  const liveIssues = useMemo(
    () => (project ? preflightProject({ project, templates: pageTemplates, settings: exportSettings, live: true }) : []),
    [project, pageTemplates, exportSettings],
  );

  // elapsed time while exporting
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [running]);

  // cancel a running export when the step is left
  useEffect(() => () => abortRef.current?.abort(), []);

  if (!project || !cover) return null;

  const largeForPhone = project.pages.length > LARGE_BOOK_PAGES && window.matchMedia('(pointer: coarse) and (max-width: 900px)').matches;
  const live = partitionIgnored(liveIssues, project.ignoredIssues);
  const ignoreGroup = (issues: PreflightIssue[]) => ignoreIssues(issues.map(issueKey));
  const pdfPagesForEstimate = (proof: boolean) => (proof ? Math.ceil(project.pages.length / 2) + 1 : project.pages.length + 1);

  const margins = effectiveMargins(project, exportSettings);
  const pageSides = project.pageSides ?? { page: 1, side: 'right' as const };
  // size of one content page in the PDF: trim (spreads: two pages) + bleed (+ crop mark margin)
  const trimMm = sizeToMm(project.size);
  const around = 2 * (project.bleed + (exportSettings.includeCropMarks ? CROP_MARK_SLUG_MM : 0));
  // single pages can go without bleed at the binding
  const noBindingBleed = project.bindingBleed === false && exportSettings.pageLayout !== 'spreads';
  const contentFile = {
    width: (exportSettings.pageLayout === 'spreads' ? 2 : 1) * trimMm.width + around - (noBindingBleed ? project.bleed : 0),
    height: trimMm.height + around,
  };

  /** Open the page (and slot) an issue refers to in the editor */
  const gotoIssue = (issue: PreflightIssue) => {
    let selection: number | null = null;
    if (issue.pageId === project.cover.id || (project.coverSpread && issue.page === 'cover')) selection = 0;
    else if (issue.pageId && issue.pageId === project.backCover?.id) selection = -1;
    else if (issue.pageId) {
      const i = project.pages.findIndex((p) => p.id === issue.pageId);
      if (i >= 0) selection = i + 1;
    }
    if (selection === null && issue.page !== undefined) selection = issue.page === 'cover' ? 0 : issue.page;
    if (selection === null) return;
    setSelectedPageIndex(selection);
    setActiveSlotId(issue.slotId ?? null);
    setStep('edit');
  };

  const mmInput = (value: string): number | undefined => {
    const n = Number(value.replace(',', '.'));
    return value.trim() === '' || !Number.isFinite(n) ? undefined : Math.min(50, Math.max(0, n));
  };

  const handleExport = (proof = false) => {
    pendingProof.current = proof;
    if (needsLogin && !onDevice) {
      setLoginMode(session.authMode);
      return;
    }
    void runExport(proof);
  };

  /**
   * Synced projects are exported on the server from their originals (stage 5) once the server has
   * the current state. Otherwise (offline, uploads pending) the browser sends the originals,
   * downloading those that are only previews on this device.
   */
  const exportAnyProject = async (proof: boolean, signal: AbortSignal): Promise<ExportResult> => {
    // the proof flag is a one-off request option, not stored with the project
    const settings = proof ? { ...exportSettings, proof: true } : exportSettings;
    if (onDevice) {
      // originals that are only previews here are downloaded; without a connection the report names them
      if (useSyncStore.getState().syncedIds.includes(project.id)) {
        setProgress({ phase: 'images', done: 0, total: usedImageIds(project).size });
        await ensureOriginals(project.id, usedImageIds(project)).catch(() => undefined);
        if (signal.aborted) throw new ExportCancelledError();
      }
      return exportProjectLocally(project, settings, pageTemplates, setProgress, signal);
    }
    if (useSyncStore.getState().syncedIds.includes(project.id)) {
      setProgress({ phase: 'sync' });
      const info = await syncNow(project.id);
      if (signal.aborted) throw new ExportCancelledError();
      if (info.phase === 'idle') return exportProjectOnServer(project, settings, pageTemplates, setProgress, signal);
      if (info.needsLogin) throw new AuthRequiredError(session?.authMode ?? 'token');
      await ensureOriginals(project.id, usedImageIds(project));
    }
    return exportProject(project, settings, pageTemplates, setProgress, signal);
  };

  const cancelExport = () => abortRef.current?.abort();

  const runExport = async (proof = pendingProof.current) => {
    pendingProof.current = proof;
    const controller = new AbortController();
    abortRef.current = controller;
    const kind: ExportKind = onDevice ? (proof ? 'proof-device' : wantsCmyk ? 'cmyk-device' : 'print-device') : proof ? 'proof' : 'print';
    const pages = pdfPagesForEstimate(proof);
    const startedAt = Date.now();
    setNow(startedAt);
    setRunning({ startedAt, estimateMs: estimateExportMs(kind, pages), kind });
    setIsExporting(true);
    setCancelled(false);
    setResult(null);
    setError(null);
    setErrorIssues([]);
    try {
      const exported = await exportAnyProject(proof, controller.signal);
      recordExportDuration(kind, Date.now() - startedAt, pages);
      setResult(exported);
    } catch (err) {
      if (err instanceof ExportCancelledError || controller.signal.aborted) {
        setCancelled(true);
        return;
      }
      if (err instanceof AuthRequiredError) {
        // Session expired or revoked meanwhile
        setSession((s) => (s ? { ...s, authMode: err.authMode, authenticated: false } : s));
        setLoginMode(err.authMode);
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
      if (err instanceof ExportError && err.report) setErrorIssues(err.report.issues);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setIsExporting(false);
      setRunning(null);
      setProgress(null);
    }
  };

  const choosePlace = (next: ExportPlace) => {
    setChosenPlace(next);
    storeExportPlace(next);
  };

  const applyPreset = (presetId: string) => {
    const p = PRINT_SERVICE_PRESETS.find((x) => x.id === presetId);
    if (!p) {
      // '' instead of undefined: survives saving, so the default preset does not come back on reload
      setExportSettings({ printServiceId: '' });
      return;
    }
    setExportSettings(exportSettingsForPreset(p));
    setProjectBleed(p.bleedMm);
  };

  const setFormat = (conformance: PdfXConformance) => {
    setExportSettings({
      pdfXConformance: conformance,
      colorProfile: conformance === 'none' ? 'sRGB' : 'CMYK',
      format: conformance === 'none' ? 'pdf' : conformance.startsWith('PDF/X-1a') ? 'pdf-x1a' : 'pdf-x4',
    });
  };

  const activeFormat =
    FORMATS.find((f) => f.conformance === exportSettings.pdfXConformance) ??
    (exportSettings.pdfXConformance === 'PDF/X-1a:2003' ? FORMATS[1] : FORMATS[0])!;

  return (
    <>
      <h2 style={{ marginBottom: 'var(--spacing-lg)' }}>Druckfertig exportieren</h2>

      <div className="card" style={{ maxWidth: '560px', width: '100%' }}>
        {/* Druckerei-Preset */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title" htmlFor="export-preset">Druckerei</label>
          <select
            id="export-preset"
            value={exportSettings.printServiceId ?? ''}
            onChange={(e) => applyPreset(e.target.value)}
            style={selectStyle}
          >
            <option value="">— Keine (eigene Einstellungen) —</option>
            {PRINT_SERVICE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.country}) — {p.notes}
              </option>
            ))}
          </select>
          <p style={hintStyle}>
            Die Druckerei legt Format, Farbraum und Prüfregeln (Seitenzahl, Auflösung) fest. Die Mindestauflösung gilt auch
            für die dpi-Warnung im Editor. Maßgeblich sind immer die aktuellen Vorgaben der Druckerei.
          </p>
        </div>

        {/* Exportziel */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Dateien</label>
          <div style={{ display: 'flex', gap: 'var(--spacing-sm)' }}>
            {(['all', 'content', 'cover'] as const).map((target) => (
              <button
                key={target}
                className={`btn ${exportSettings.target === target ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setExportSettings({ target })}
              >
                {target === 'cover' ? 'Nur Umschlag' : target === 'content' ? 'Nur Innenteil' : 'Umschlag + Innenteil'}
              </button>
            ))}
          </div>
        </div>

        {/* Format */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Format</label>
          <div style={{ display: 'flex', gap: 'var(--spacing-sm)', flexWrap: 'wrap' }}>
            {FORMATS.map((f) => (
              <button
                key={f.conformance}
                className={`btn ${activeFormat.conformance === f.conformance ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setFormat(f.conformance)}
              >
                {f.label}
              </button>
            ))}
          </div>
          <p style={hintStyle}>{activeFormat.hint}</p>
          {!onDevice && capabilityHint(activeFormat.conformance, capabilities) && (
            <p style={{ ...hintStyle, color: SEVERITY_COLOR.warning }} data-testid="format-capability-hint">
              {capabilityHint(activeFormat.conformance, capabilities)}
            </p>
          )}
        </div>

        {/* Ort */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }} data-testid="export-place">
          <label className="section-title">PDF erstellen</label>
          <div style={{ display: 'flex', gap: 'var(--spacing-sm)', flexWrap: 'wrap' }}>
            {(['device', 'server'] as const).map((p) => (
              <button
                key={p}
                type="button"
                className={`btn ${place === p ? 'btn-primary' : 'btn-secondary'}`}
                aria-pressed={place === p}
                onClick={() => choosePlace(p)}
                disabled={isExporting || (p === 'device' && !localExportSupported())}
              >
                {p === 'server' ? 'Auf dem Server' : 'Auf diesem Gerät'}
              </button>
            ))}
          </div>
          <p style={hintStyle}>
            {!localExportSupported()
              ? 'Dieser Browser kann keine PDFs auf dem Gerät erstellen.'
              : onDevice
                ? 'Ohne Anmeldung und ohne Upload: Das PDF entsteht im Browser. Seite währenddessen geöffnet lassen.'
                : 'Bilder, die noch nicht auf dem Server liegen, werden für den Export hochgeladen.'}
          </p>
          {onDevice && wantsCmyk && (
            <p style={hintStyle} data-testid="export-cmyk-device">
              Für CMYK und PDF/X lädt die App beim ersten Mal ca. 12 MB, danach geht es auch ohne Verbindung. Die Umwandlung dauert je
              nach Gerät und Seitenzahl mehrere Minuten.
              {largeForPhone && ' Dieses Buch ist groß für ein Handy: Bricht der Export ab, bitte am Computer exportieren.'}
            </p>
          )}
          {onDevice && wantsCmyk && (
            <p style={hintStyle}>
              Mit{' '}
              <a href="https://github.com/okathira/ghostpdl-wasm" target="_blank" rel="noreferrer">
                Ghostscript
              </a>{' '}
              (
              <a href="/licenses/ghostscript-AGPL-3.0.txt" target="_blank" rel="noreferrer">
                AGPL 3.0
              </a>
              ) und dem Farbprofil ISO Coated v2 der ECI (
              <a href="/licenses/ISOcoated_v2_eci.txt" target="_blank" rel="noreferrer">
                Lizenz
              </a>
              ). MemoryInk ist freie Software:{' '}
              <a href="https://github.com/tvyzqx/MemoryInk" target="_blank" rel="noreferrer">
                Quellcode
              </a>
              .
            </p>
          )}
        </div>

        {/* DPI */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title" htmlFor="export-dpi">Auflösung</label>
          <select
            id="export-dpi"
            value={exportSettings.dpi}
            onChange={(e) => setExportSettings({ dpi: Number(e.target.value) })}
            style={selectStyle}
          >
            <option value={150}>150 dpi (Korrekturabzug, kleine Datei)</option>
            <option value={300}>300 dpi (Druck)</option>
            <option value={600}>600 dpi (maximale Qualität, sehr große Datei)</option>
          </select>
          <p style={hintStyle}>Bilder werden passend zugeschnitten und auf diese Auflösung verkleinert, aber nie hochgerechnet.</p>
        </div>

        {/* Optionen */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Optionen</label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)' }}>
            <input
              type="checkbox"
              checked={exportSettings.includeCropMarks}
              onChange={(e) => setExportSettings({ includeCropMarks: e.target.checked })}
            />
            Schnittmarken (außerhalb des Beschnitts)
          </label>
          <p style={hintStyle}>
            Schnittmarken brauchen {CROP_MARK_SLUG_MM} mm zusätzlichen weißen Rand um den Beschnitt — das PDF ist dann größer
            als Endformat + Beschnitt. Fotobuch-Dienste möchten PDFs ohne Schnittmarken; nur einschalten, wenn die Druckerei
            sie verlangt.
          </p>
        </div>

        {/* Seitenanordnung */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title" htmlFor="export-layout">Innenseiten</label>
          <select
            id="export-layout"
            value={exportSettings.pageLayout ?? 'single'}
            onChange={(e) => setExportSettings({ pageLayout: e.target.value as 'single' | 'spreads' })}
            style={selectStyle}
          >
            <option value="single">Einzelseiten (Standard)</option>
            <option value="spreads">Doppelseiten (Layflat-Bindung)</option>
          </select>
          <p style={hintStyle}>
            Doppelseiten: eine PDF-Seite pro aufgeschlagener Doppelseite (1 | 2–3 | …), Beschnitt nur außen. Nur wählen, wenn die Druckerei das verlangt.
          </p>
        </div>

        {/* Ränder & Beschnitt */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }} data-testid="export-margins">
          <label className="section-title">Ränder &amp; Beschnitt</label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 'var(--spacing-sm)' }}>
            <label style={{ fontSize: '0.875rem' }}>
              Beschnitt (mm)
              <input
                type="number"
                data-testid="export-bleed"
                min={0}
                max={10}
                step={0.5}
                value={project.bleed}
                onChange={(e) => {
                  const v = mmInput(e.target.value);
                  if (v !== undefined) setProjectBleed(v);
                }}
                style={selectStyle}
              />
            </label>
            <label style={{ fontSize: '0.875rem' }}>
              Rand (mm)
              <input
                type="number"
                data-testid="export-safe-margin"
                min={0}
                max={50}
                step={0.5}
                value={exportSettings.safeMarginMm ?? ''}
                placeholder={`${formatMm(margins.edge)} (${margins.source.edge === 'preset' ? 'Druckerei' : 'Standard'})`}
                onChange={(e) => setExportSettings({ safeMarginMm: mmInput(e.target.value) })}
                style={selectStyle}
              />
            </label>
            <label style={{ fontSize: '0.875rem' }}>
              Bund (mm)
              <input
                type="number"
                data-testid="export-gutter"
                min={0}
                max={50}
                step={0.5}
                value={exportSettings.gutterMarginMm ?? ''}
                placeholder={`${formatMm(margins.gutter)} (${margins.source.gutter === 'preset' ? 'Druckerei' : 'berechnet'})`}
                onChange={(e) => setExportSettings({ gutterMarginMm: mmInput(e.target.value) })}
                style={selectStyle}
              />
            </label>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 'var(--spacing-sm)', marginTop: 'var(--spacing-sm)' }}>
            <label style={{ fontSize: '0.875rem' }}>
              Seite Nr.
              <input
                type="number"
                data-testid="export-side-page"
                min={1}
                max={Math.max(1, project.pages.length)}
                step={1}
                value={pageSides.page}
                onChange={(e) => {
                  const page = Math.round(Number(e.target.value));
                  if (page >= 1 && page <= Math.max(1, project.pages.length)) setPageSides({ ...pageSides, page });
                }}
                style={selectStyle}
              />
            </label>
            <label style={{ fontSize: '0.875rem' }}>
              … liegt im Buch
              <select
                data-testid="export-side"
                value={pageSides.side}
                onChange={(e) => setPageSides({ ...pageSides, side: e.target.value as 'left' | 'right' })}
                style={selectStyle}
              >
                <option value="right">rechts</option>
                <option value="left">links</option>
              </select>
            </label>
            <label style={{ fontSize: '0.875rem' }}>
              Beschnitt am Bund
              <select
                data-testid="export-binding-bleed"
                value={project.bindingBleed === false ? 'none' : 'all'}
                onChange={(e) => setBindingBleed(e.target.value === 'all')}
                disabled={exportSettings.pageLayout === 'spreads'}
                style={selectStyle}
              >
                <option value="all">ja (rundum)</option>
                <option value="none">nein (nur außen)</option>
              </select>
            </label>
          </div>
          <p style={hintStyle} data-testid="export-sides-hint">
            Seite 1 liegt {firstPageSide(project) === 'right' ? 'rechts' : 'links'}, danach abwechselnd. Das bestimmt Doppelseiten,
            Bund und Hilfslinien.
            {noBindingBleed
              ? ' Ohne Beschnitt am Bund: linke Seiten haben rechts keinen Beschnitt, rechte Seiten links keinen.'
              : ''}
          </p>
          {preset && noBindingBleed && preset.bleedMm > 0 && (
            <p style={{ ...hintStyle, color: SEVERITY_COLOR.warning }} data-testid="binding-bleed-hint">
              Das PDF ist dadurch {formatMm(project.bleed)} mm schmaler als mit Beschnitt rundum. Nur wählen, wenn die Druckerei das
              verlangt.
            </p>
          )}
          {preset && preset.bleedMm !== project.bleed && (
            <p style={{ ...hintStyle, color: SEVERITY_COLOR.warning }} data-testid="bleed-preset-hint">
              {preset.name} erwartet {formatMm(preset.bleedMm)} mm Beschnitt.{' '}
              <button type="button" className="btn btn-secondary" style={{ padding: '0 0.4rem', fontSize: '0.75rem' }} onClick={() => setProjectBleed(preset.bleedMm)}>
                Übernehmen
              </button>
            </p>
          )}
          <p style={hintStyle}>
            Beschnitt: so weit laufen randabfallende Bilder und Farben über das Endformat hinaus. Rand: Mindestabstand von
            Text zur Schnittkante. Bund: Mindestabstand zur Bindung — leer lassen für den berechneten Wert (Rand + 3 mm
            Klebebindung bzw. 4 mm Hardcover + 20 % der Buchblockdicke; bei Doppelseiten/Layflat nur der Rand). Hilfslinien
            und Prüfung im Editor verwenden dieselben Werte.
          </p>
        </div>

        {/* Umschlag */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label className="section-title">Umschlag &amp; Buchrücken</label>
          <div style={{ display: 'flex', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-sm)' }}>
            <div style={{ flex: 1 }}>
              <label htmlFor="export-paper" style={{ ...hintStyle, display: 'block', marginTop: 0, marginBottom: '0.25rem' }}>
                Papier
              </label>
              <select
                id="export-paper"
                value={paperStock}
                onChange={(e) => setExportSettings({ paperStock: e.target.value as PaperStock })}
                style={{ ...selectStyle, fontSize: '0.8rem' }}
              >
                {Object.entries(PAPER_STOCKS).map(([key, { label }]) => (
                  <option key={key} value={key}>{label}</option>
                ))}
              </select>
            </div>
            <div style={{ flex: 1 }}>
              <label htmlFor="export-binding" style={{ ...hintStyle, display: 'block', marginTop: 0, marginBottom: '0.25rem' }}>
                Einband
              </label>
              <select
                id="export-binding"
                value={coverType}
                onChange={(e) => setExportSettings({ coverType: e.target.value as 'softcover' | 'hardcover' })}
                style={{ ...selectStyle, fontSize: '0.8rem' }}
              >
                <option value="softcover">Softcover</option>
                <option value="hardcover">Hardcover</option>
              </select>
            </div>
            <div style={{ flex: 1 }}>
              <label htmlFor="export-spine" style={{ ...hintStyle, display: 'block', marginTop: 0, marginBottom: '0.25rem' }}>
                Rücken (mm)
              </label>
              <input
                id="export-spine"
                type="number"
                min={0}
                step={0.1}
                placeholder="auto"
                value={exportSettings.spineWidthMm ?? ''}
                onChange={(e) =>
                  setExportSettings({ spineWidthMm: e.target.value === '' ? undefined : Number(e.target.value) })
                }
                style={{ ...selectStyle, fontSize: '0.8rem' }}
              />
            </div>
          </div>
          {coverType === 'hardcover' && (
            <div style={{ display: 'flex', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-sm)' }}>
              <div style={{ flex: 1 }}>
                <label htmlFor="export-wrap" style={{ ...hintStyle, display: 'block', marginTop: 0, marginBottom: '0.25rem' }}>
                  Einschlag (mm)
                </label>
                <input
                  id="export-wrap"
                  type="number"
                  min={0}
                  max={50}
                  step={0.5}
                  placeholder={preset?.coverWrapMm !== undefined ? `${formatMm(preset.coverWrapMm)} (Druckerei)` : `${formatMm(project.bleed)} (Beschnitt)`}
                  value={exportSettings.coverWrapMm ?? ''}
                  onChange={(e) => setExportSettings({ coverWrapMm: e.target.value === '' ? undefined : Number(e.target.value) })}
                  style={{ ...selectStyle, fontSize: '0.8rem' }}
                />
              </div>
              <div style={{ flex: 1 }}>
                <label htmlFor="export-board" style={{ ...hintStyle, display: 'block', marginTop: 0, marginBottom: '0.25rem' }}>
                  Deckel größer als Seite (mm)
                </label>
                <input
                  id="export-board"
                  type="number"
                  min={0}
                  max={30}
                  step={0.5}
                  placeholder={`${formatMm(preset?.coverType === 'hardcover' ? (preset.coverPanelExtraMm ?? 0) : 0)}${preset?.coverType === 'hardcover' ? ' (Druckerei)' : ''}`}
                  value={exportSettings.coverPanelExtraMm ?? ''}
                  onChange={(e) =>
                    setExportSettings({ coverPanelExtraMm: e.target.value === '' ? undefined : Number(e.target.value) })
                  }
                  style={{ ...selectStyle, fontSize: '0.8rem' }}
                />
              </div>
            </div>
          )}

          <div
            style={{
              padding: 'var(--spacing-md)',
              background: 'var(--color-background)',
              borderRadius: 'var(--radius-md)',
              fontSize: '0.875rem',
            }}
          >
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.25rem' }}>
              <span style={{ color: 'var(--color-text-muted)' }}>Buchrücken:</span>
              <span style={{ fontWeight: 500 }}>
                {cover.spineWidth} mm{' '}
                {exportSettings.spineWidthMm
                  ? '(manuell)'
                  : coverSpec.spineModel
                    ? `(${preset!.name}, ${project.pages.length} Seiten)`
                    : '(berechnet)'}
              </span>
              {coverSpec.panelExtraMm ? (
                <>
                  <span style={{ color: 'var(--color-text-muted)' }}>Buchdeckel:</span>
                  <span style={{ fontWeight: 500 }} data-testid="export-cover-panel">
                    {Math.round(cover.frontPanel.width * 10) / 10} × {Math.round(cover.frontPanel.height * 10) / 10} mm
                    (Seite + {formatMm(coverSpec.panelExtraMm)} mm)
                  </span>
                </>
              ) : null}
              <span style={{ color: 'var(--color-text-muted)' }}>Umschlag (Endformat):</span>
              <span style={{ fontWeight: 500 }}>
                {Math.round(cover.trimWidth * 10) / 10} × {Math.round(cover.trimHeight * 10) / 10} mm
              </span>
              <span style={{ color: 'var(--color-text-muted)' }}>
                {coverType === 'hardcover' ? 'Einschlag:' : 'Beschnitt:'}
              </span>
              <span style={{ fontWeight: 500 }} data-testid="export-cover-wrap">
                {formatMm(cover.wrap)} mm
                {coverType === 'hardcover'
                  ? exportSettings.coverWrapMm !== undefined
                    ? ' (eigener Wert)'
                    : coverSpec.coverWrapMm !== undefined
                      ? ' (Druckerei-Vorgabe)'
                      : ' (wie Beschnitt)'
                  : ''}
              </span>
              <span style={{ color: 'var(--color-text-muted)' }}>Datei (mit {coverType === 'hardcover' ? 'Einschlag' : 'Beschnitt'}):</span>
              <span style={{ fontWeight: 500 }}>
                {Math.round(cover.bleedBox.width * 10) / 10} × {Math.round(cover.bleedBox.height * 10) / 10} mm
              </span>
            </div>
          </div>
          <p style={hintStyle} data-testid="export-spine-hint">
            {coverSpec.spineModel && !exportSettings.spineWidthMm
              ? `Die Rückenbreite folgt der Seitenzahl nach den Angaben von „${preset!.name}“` +
                (coverSpec.spineModel.tolerancePercent
                  ? ` (Fertigungstoleranz bis ${coverSpec.spineModel.tolerancePercent} %: Rückentext und Motive nicht bis an die Rückenkanten legen).`
                  : '.') +
                ' Nennt die Druckerei für deine Seitenzahl einen anderen Wert, trage ihn manuell ein.'
              : 'Die Rückenbreite ist eine Schätzung. Wenn die Druckerei einen exakten Wert nennt, trage ihn manuell ein.'}
            {coverType === 'hardcover' &&
              ' Einschlag und Deckelgröße unterscheiden sich zwischen Druckereien: Werte aus dem Datenblatt (Datenformat − Endformat des Umschlags) hier eintragen; der Editor zeigt sie als Hilfslinien.'}
          </p>
        </div>

        {/* Zusammenfassung */}
        <div
          style={{
            padding: 'var(--spacing-md)',
            background: 'var(--color-background)',
            borderRadius: 'var(--radius-md)',
            marginBottom: 'var(--spacing-lg)',
          }}
        >
          <div className="section-title">Zusammenfassung</div>
          <div style={{ fontSize: '0.875rem' }}>
            <div>Projekt: {project.name}</div>
            <div>
              Endformat: {project.size.width}×{project.size.height} {project.size.unit}, Beschnitt {project.bleed} mm
            </div>
            <div>Innenseiten: {project.pages.length}</div>
            <div data-testid="export-content-file-size">
              PDF-Seite Innenteil: {formatMm(contentFile.width)} × {formatMm(contentFile.height)} mm (Endformat + 2 ×{' '}
              {formatMm(project.bleed)} mm Beschnitt{noBindingBleed ? ', am Bund keiner' : ''}{exportSettings.includeCropMarks ? ` + 2 × ${CROP_MARK_SLUG_MM} mm Rand für Schnittmarken` : ''})
            </div>
            {project.coverSpread && <div data-testid="export-cover-surface">Umschlag: als eine Fläche gestaltet</div>}
            <div>
              Farbe: {exportSettings.pdfXConformance === 'none' && exportSettings.colorProfile !== 'CMYK' ? 'sRGB' : 'CMYK'}
              {exportSettings.pdfXConformance !== 'none' ? ` · ${exportSettings.pdfXConformance}` : ''}
            </div>
          </div>
        </div>

        {/* Prüfung vor dem Export */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }} data-testid="live-preflight">
          <div className="section-title">Prüfung</div>
          {live.shown.length === 0 ? (
            <p style={{ fontSize: '0.875rem', color: '#2e7d32', margin: 0 }}>
              ✓ {live.ignored.length > 0 ? 'Keine weiteren Auffälligkeiten.' : 'Keine Auffälligkeiten gefunden.'}
            </p>
          ) : (
            <IssueList issues={live.shown} onGoto={gotoIssue} onIgnore={ignoreGroup} />
          )}
          {live.ignored.length > 0 && (
            <div style={{ ...hintStyle, marginTop: 'var(--spacing-sm)' }} data-testid="ignored-issues">
              {live.ignored.length === 1 ? '1 Hinweis ignoriert' : `${live.ignored.length} Hinweise ignoriert`}
              {' · '}
              <button type="button" style={inlineLinkStyle} onClick={() => setShowIgnored((v) => !v)} data-testid="ignored-issues-toggle">
                {showIgnored ? 'Ausblenden' : 'Anzeigen'}
              </button>
              {' · '}
              <button type="button" style={inlineLinkStyle} onClick={() => restoreIgnoredIssues()} data-testid="ignored-issues-restore">
                Alle wieder prüfen
              </button>
              {showIgnored && (
                <div style={{ opacity: 0.7 }}>
                  <IssueList issues={live.ignored} onGoto={gotoIssue} />
                </div>
              )}
            </div>
          )}
          <p style={hintStyle}>
            Geprüft ohne PDF: Ränder und Bund, leere Plätze, Schriftgröße, doppelte Bilder, Seitenzahl, Auflösung. Ob Text
            in seinen Platz passt, zeigt der Editor (roter Rahmen) und der Prüfbericht des Exports.
          </p>
        </div>

        {/* Ergebnis */}
        {error && (
          <div
            role="alert"
            style={{
              padding: 'var(--spacing-md)',
              border: '1px solid #c0392b',
              borderRadius: 'var(--radius-md)',
              marginBottom: 'var(--spacing-lg)',
              fontSize: '0.875rem',
            }}
          >
            <strong>Export fehlgeschlagen:</strong> {error}
            {errorIssues.length > 0 && <IssueList issues={errorIssues} />}
          </div>
        )}

        {result && (
          <div
            data-testid="export-result"
            style={{
              padding: 'var(--spacing-md)',
              border: `1px solid ${result.report.ok ? '#27ae60' : '#b9770e'}`,
              borderRadius: 'var(--radius-md)',
              marginBottom: 'var(--spacing-lg)',
              fontSize: '0.875rem',
            }}
          >
            <div style={{ fontWeight: 600, marginBottom: 'var(--spacing-sm)' }}>
              {result.report.proof
                ? '✓ Korrekturabzug erstellt — nicht für den Druck'
                : result.report.ok
                  ? '✓ Export erfolgreich'
                  : '⚠ Export erstellt — bitte Hinweise prüfen'}
            </div>
            <div style={{ display: 'flex', gap: 'var(--spacing-sm)', flexWrap: 'wrap', marginBottom: 'var(--spacing-sm)' }}>
              {result.downloadUrls.proof && (
                <a className="btn btn-secondary" href={getDownloadUrl(result.downloadUrls.proof)} download={result.fileNames?.proof ?? ''}>
                  ⬇ Korrekturabzug
                </a>
              )}
              {result.downloadUrls.cover && (
                <a className="btn btn-secondary" href={getDownloadUrl(result.downloadUrls.cover)} download={result.fileNames?.cover ?? ''}>
                  ⬇ Umschlag
                </a>
              )}
              {result.downloadUrls.content && (
                <a className="btn btn-secondary" href={getDownloadUrl(result.downloadUrls.content)} download={result.fileNames?.content ?? ''}>
                  ⬇ Innenteil
                </a>
              )}
              {result.downloadUrls.report && (
                <a className="btn btn-secondary" href={getDownloadUrl(result.downloadUrls.report)} download={result.fileNames?.report ?? ''}>
                  ⬇ Prüfbericht
                </a>
              )}
            </div>
            <div style={hintStyle}>
              {result.report.colorSpace}
              {result.report.pdfx ? ` · ${result.report.pdfx}` : ''}
              {result.report.iccProfile ? ` · ${result.report.iccProfile}` : ''} · {result.report.dpi} dpi ·{' '}
              {result.fileNames
                ? 'Auf diesem Gerät erstellt — bitte herunterladen, bevor du diesen Schritt verlässt.'
                : 'Downloads bleiben ca. 30 Minuten verfügbar.'}
            </div>
            {partitionIgnored(result.report.issues, project.ignoredIssues).shown.length > 0 && (
              <IssueList issues={partitionIgnored(result.report.issues, project.ignoredIssues).shown} onIgnore={ignoreGroup} />
            )}
          </div>
        )}

        {!onDevice && session && session.authMode !== 'none' && (
          <div data-testid="export-login-status" style={{ ...hintStyle, marginBottom: 'var(--spacing-sm)' }}>
            {session.authenticated ? (
              <>
                Angemeldet als <strong>{session.user?.name}</strong>
                {session.authMode === 'token' && (
                  <>
                    {' · '}
                    <button
                      type="button"
                      className="btn-link"
                      style={{ background: 'none', border: 'none', padding: 0, color: 'inherit', textDecoration: 'underline', cursor: 'pointer' }}
                      onClick={async () => {
                        await logout();
                        setSession({ authMode: session.authMode, authenticated: false });
                      }}
                    >
                      Abmelden
                    </button>
                  </>
                )}
              </>
            ) : (
              'Der Export-Server verlangt eine Anmeldung.'
            )}
          </div>
        )}

        {cancelled && !isExporting && (
          <div role="status" data-testid="export-cancelled" style={{ ...hintStyle, marginBottom: 'var(--spacing-sm)' }}>
            Export abgebrochen.
          </div>
        )}

        {running && (
          <div className="export-progress" role="status" aria-live="polite" data-testid="export-progress">
            <div className="export-progress-head">
              <span>{progressLabel(progress)}</span>
              <span data-testid="export-elapsed">
                {formatDuration(now - running.startedAt)}
                {running.estimateMs !== null && ` von ca. ${formatDuration(running.estimateMs)}`}
              </span>
            </div>
            <div
              className={`export-progress-bar${running.estimateMs === null ? ' indeterminate' : ''}`}
              role="progressbar"
              aria-label="Exportfortschritt"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={running.estimateMs !== null ? Math.round(exportShare(now - running.startedAt, running.estimateMs) * 100) : undefined}
            >
              <div
                style={running.estimateMs !== null ? { width: `${exportShare(now - running.startedAt, running.estimateMs) * 100}%` } : undefined}
              />
            </div>
            <div className="export-progress-foot">
              <span style={hintStyle}>
                {running.estimateMs !== null
                  ? now - running.startedAt > running.estimateMs
                    ? `Dauert länger als beim letzten Mal — ${onDevice ? 'das Gerät' : 'der Server'} arbeitet noch.`
                    : 'Schätzung nach dem letzten Export auf diesem Gerät.'
                  : `${onDevice ? 'Das Gerät' : 'Der Server'} arbeitet noch — beim ersten Export gibt es noch keine Schätzung.`}
              </span>
              <button type="button" className="btn btn-secondary" onClick={cancelExport} data-testid="export-cancel">
                Abbrechen
              </button>
            </div>
          </div>
        )}

        <div className="step-actions export-actions">
          <button className="btn btn-secondary" onClick={() => setStep('edit')} disabled={isExporting}>
            ← Zurück
          </button>
          <button
            className="btn btn-secondary"
            onClick={() => handleExport(true)}
            disabled={isExporting}
            data-testid="export-proof"
            title="Ein PDF zum Ansehen und Weitergeben: Umschlag und Doppelseiten im Endformat, 150 dpi, mit Vermerk „Korrekturabzug“ unter jeder Seite — nicht für den Druck"
          >
            Korrekturabzug
          </button>
          <button className="btn btn-primary" onClick={() => handleExport(false)} disabled={isExporting} style={{ flex: 1 }}>
            {isExporting ? progressLabel(progress) : needsLogin && !onDevice ? 'Anmelden und exportieren' : 'PDF exportieren'}
          </button>
        </div>
      </div>

      {loginMode && (
        <LoginDialog
          authMode={loginMode}
          onCancel={() => setLoginMode(null)}
          onLoggedIn={(s) => {
            setSession(s);
            setLoginMode(null);
            void runExport(); // continue with the export the user asked for
          }}
        />
      )}
    </>
  );
}

const inlineLinkStyle = { background: 'none', border: 'none', padding: 0, color: 'inherit', textDecoration: 'underline', cursor: 'pointer', font: 'inherit' } as const;

/** Share of the expected duration (0–0.95: never full while the server still works) */
function exportShare(elapsedMs: number, estimateMs: number): number {
  return Math.min(0.95, Math.max(0.02, elapsedMs / Math.max(1, estimateMs)));
}

function IssueList({
  issues,
  onGoto,
  onIgnore,
}: {
  issues: PreflightIssue[];
  onGoto?: (issue: PreflightIssue) => void;
  /** „Ignorieren“: hide all issues of a group */
  onIgnore?: (issues: PreflightIssue[]) => void;
}) {
  const linkStyle = { background: 'none', border: 'none', padding: 0, color: 'inherit', textDecoration: 'underline', cursor: 'pointer', font: 'inherit' } as const;
  return (
    <ul style={{ listStyle: 'none', padding: 0, margin: 'var(--spacing-sm) 0 0', display: 'grid', gap: '0.35rem' }}>
      {groupIssues(issues).map(({ issue, count, pages, all }) => (
        <li key={`${issue.severity}-${issue.code}-${issue.message}`} style={{ color: SEVERITY_COLOR[issue.severity] }} data-code={issue.code}>
          <strong>{SEVERITY_LABEL[issue.severity]}:</strong> {count > 1 ? `${count}× ` : ''}
          {count > 1 ? issue.message.replace(/^(Seite \d+|Cover|Rückseite): /, '') : issue.message}
          {onGoto && all.some((i) => i.page !== undefined) ? (
            <span style={{ color: 'var(--color-text-muted)' }}>
              {' ('}
              {all
                .filter((i, n, list) => i.page !== undefined && list.findIndex((j) => j.pageId === i.pageId && j.page === i.page) === n)
                .slice(0, 8)
                .map((i, n) => (
                  <span key={`${i.pageId ?? i.page}-${n}`}>
                    {n > 0 && ', '}
                    <button type="button" style={linkStyle} data-testid="issue-goto" onClick={() => onGoto(i)}>
                      {issueLabel(i)}
                    </button>
                  </span>
                ))}
              {count > 8 ? ', …' : ''}
              {')'}
            </span>
          ) : (
            count > 1 &&
            pages.length > 0 && <span style={{ color: 'var(--color-text-muted)' }}> ({formatPages(pages)})</span>
          )}
          {onIgnore && (
            <>
              {' '}
              <button
                type="button"
                className="issue-ignore"
                data-testid="issue-ignore"
                onClick={() => onIgnore(all)}
                title={count > 1 ? `Diese ${count} Hinweise ignorieren (bleibt im Projekt gespeichert)` : 'Diesen Hinweis ignorieren (bleibt im Projekt gespeichert)'}
              >
                Ignorieren
              </button>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Short page label of an issue: „Cover“, „Rückseite“, „S. 3“ */
function issueLabel(issue: PreflightIssue): string {
  if (issue.page === 'cover') return issue.message.startsWith('Rückseite') ? 'Rückseite' : 'Cover';
  return `S. ${issue.page}`;
}

function formatMm(v: number): string {
  return v.toLocaleString('de-DE', { maximumFractionDigits: 1 });
}
