import { useState, useRef, useCallback } from 'react';
import { Stage, Layer, Rect, Transformer, Text as KonvaText } from 'react-konva';
import type Konva from 'konva';
import { useAppStore } from '../store';
import type { PageTemplate, SlotDefinition, SlotType, ImageFit } from '@memoryink/core';
import { generateId } from '@memoryink/core';
import { TemplateShare } from './TemplateShare';

// ============================================
// Types
// ============================================

interface EditorSlot extends SlotDefinition {
  selected?: boolean;
}

interface EditorState {
  name: string;
  category: string;
  slots: EditorSlot[];
  selectedId: string | null;
  gridSize: number;
  snapToGrid: boolean;
  showGrid: boolean;
}

// Canvas size in pixels (100×100 page units mapped to pixels)
const CANVAS_W = 560;
const CANVAS_H = 420;
const PAGE_BG = '#ffffff';

// ============================================
// Utility
// ============================================

function snap(value: number, grid: number): number {
  return Math.round(value / grid) * grid;
}

function pctToCanvas(pct: number, dimension: number): number {
  return (pct / 100) * dimension;
}

function canvasToPct(px: number, dimension: number): number {
  return (px / dimension) * 100;
}

// ============================================
// Slot colours
// ============================================

const SLOT_FILL: Record<SlotType, string> = {
  image: 'rgba(99,102,241,0.15)',
  text: 'rgba(251,146,60,0.15)',
};

const SLOT_STROKE: Record<SlotType, string> = {
  image: '#6366f1',
  text: '#fb923c',
};

// ============================================
// Component
// ============================================

export function TemplateEditorStep() {
  const { setStep, pageTemplates } = useAppStore();

  const [state, setState] = useState<EditorState>({
    name: 'Mein Template',
    category: 'custom',
    slots: [],
    selectedId: null,
    gridSize: 5,
    snapToGrid: true,
    showGrid: true,
  });

  const [newSlotType, setNewSlotType] = useState<SlotType>('image');
  const [isDrawing, setIsDrawing] = useState(false);
  const [drawStart, setDrawStart] = useState<{ x: number; y: number } | null>(null);
  const [drawRect, setDrawRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [exportJson, setExportJson] = useState<string | null>(null);

  const transformerRef = useRef<Konva.Transformer>(null);
  const stageRef = useRef<Konva.Stage>(null);

  // ── Selected slot ───────────────────────────────────────────────────────

  const selectedSlot = state.selectedId
    ? state.slots.find((s) => s.id === state.selectedId) ?? null
    : null;

  // ── Drawing new slot ────────────────────────────────────────────────────

  const handleStageMouseDown = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => {
      // Only start drawing if clicking on the background
      if (e.target !== e.target.getStage() && e.target.name() !== 'background') return;

      setState((s) => ({ ...s, selectedId: null }));
      const pos = e.target.getStage()!.getPointerPosition()!;
      const x = state.snapToGrid ? snap(canvasToPct(pos.x, CANVAS_W), state.gridSize) : canvasToPct(pos.x, CANVAS_W);
      const y = state.snapToGrid ? snap(canvasToPct(pos.y, CANVAS_H), state.gridSize) : canvasToPct(pos.y, CANVAS_H);
      setDrawStart({ x, y });
      setIsDrawing(true);
    },
    [state.snapToGrid, state.gridSize]
  );

  const handleStageMouseMove = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => {
      if (!isDrawing || !drawStart) return;
      const pos = e.target.getStage()!.getPointerPosition()!;
      const curX = canvasToPct(pos.x, CANVAS_W);
      const curY = canvasToPct(pos.y, CANVAS_H);
      setDrawRect({
        x: Math.min(drawStart.x, curX),
        y: Math.min(drawStart.y, curY),
        w: Math.abs(curX - drawStart.x),
        h: Math.abs(curY - drawStart.y),
      });
    },
    [isDrawing, drawStart]
  );

  const handleStageMouseUp = useCallback(() => {
    if (!isDrawing || !drawRect || drawRect.w < 2 || drawRect.h < 2) {
      setIsDrawing(false);
      setDrawStart(null);
      setDrawRect(null);
      return;
    }

    const g = state.gridSize;
    const newSlot: EditorSlot = {
      id: generateId(),
      type: newSlotType,
      x: state.snapToGrid ? snap(drawRect.x, g) : drawRect.x,
      y: state.snapToGrid ? snap(drawRect.y, g) : drawRect.y,
      width: state.snapToGrid ? Math.max(g, snap(drawRect.w, g)) : drawRect.w,
      height: state.snapToGrid ? Math.max(g, snap(drawRect.h, g)) : drawRect.h,
      imageFit: newSlotType === 'image' ? 'cover' : undefined,
    };

    setState((s) => ({
      ...s,
      slots: [...s.slots, newSlot],
      selectedId: newSlot.id,
    }));
    setIsDrawing(false);
    setDrawStart(null);
    setDrawRect(null);
  }, [isDrawing, drawRect, newSlotType, state.gridSize, state.snapToGrid]);

  // ── Slot drag end ────────────────────────────────────────────────────────

  const handleSlotDragEnd = useCallback(
    (id: string, e: Konva.KonvaEventObject<DragEvent>) => {
      const node = e.target;
      let x = canvasToPct(node.x(), CANVAS_W);
      let y = canvasToPct(node.y(), CANVAS_H);
      if (state.snapToGrid) {
        x = snap(x, state.gridSize);
        y = snap(y, state.gridSize);
        node.x(pctToCanvas(x, CANVAS_W));
        node.y(pctToCanvas(y, CANVAS_H));
      }
      setState((s) => ({
        ...s,
        slots: s.slots.map((sl) => (sl.id === id ? { ...sl, x, y } : sl)),
      }));
    },
    [state.snapToGrid, state.gridSize]
  );

  // ── Transform end (resize) ────────────────────────────────────────────────

  const handleTransformEnd = useCallback(
    (id: string, e: Konva.KonvaEventObject<Event>) => {
      const node = e.target;
      const scaleX = node.scaleX();
      const scaleY = node.scaleY();
      node.scaleX(1);
      node.scaleY(1);

      let x = canvasToPct(node.x(), CANVAS_W);
      let y = canvasToPct(node.y(), CANVAS_H);
      let width = canvasToPct(node.width() * scaleX, CANVAS_W);
      let height = canvasToPct(node.height() * scaleY, CANVAS_H);

      if (state.snapToGrid) {
        x = snap(x, state.gridSize);
        y = snap(y, state.gridSize);
        width = Math.max(state.gridSize, snap(width, state.gridSize));
        height = Math.max(state.gridSize, snap(height, state.gridSize));
      }

      setState((s) => ({
        ...s,
        slots: s.slots.map((sl) =>
          sl.id === id ? { ...sl, x, y, width, height } : sl
        ),
      }));
    },
    [state.snapToGrid, state.gridSize]
  );

  // ── Delete selected slot ─────────────────────────────────────────────────

  const deleteSelected = useCallback(() => {
    if (!state.selectedId) return;
    setState((s) => ({
      ...s,
      slots: s.slots.filter((sl) => sl.id !== s.selectedId),
      selectedId: null,
    }));
  }, [state.selectedId]);

  // ── Export as JSON ──────────────────────────────────────────────────────

  const handleExport = useCallback(() => {
    const template: PageTemplate = {
      id: generateId(),
      name: state.name,
      category: state.category,
      slots: state.slots.map(({ selected: _s, ...slot }) => slot),
    };
    setExportJson(JSON.stringify(template, null, 2));
  }, [state]);

  // ── Download JSON ────────────────────────────────────────────────────────

  const handleDownload = useCallback(() => {
    if (!exportJson) return;
    const blob = new Blob([exportJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${state.name.replace(/\s+/g, '-').toLowerCase()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [exportJson, state.name]);

  // ── Keyboard shortcut (Delete) ────────────────────────────────────────────

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Delete' || e.key === 'Backspace') deleteSelected();
    },
    [deleteSelected]
  );

  // ── Grid lines ───────────────────────────────────────────────────────────

  const gridLines: React.ReactElement[] = [];
  if (state.showGrid) {
    const step = (state.gridSize / 100) * CANVAS_W;
    for (let x = step; x < CANVAS_W; x += step) {
      gridLines.push(
        <Rect
          key={`gv${x}`}
          x={x}
          y={0}
          width={0.5}
          height={CANVAS_H}
          fill="rgba(0,0,0,0.07)"
          listening={false}
        />
      );
    }
    const stepH = (state.gridSize / 100) * CANVAS_H;
    for (let y = stepH; y < CANVAS_H; y += stepH) {
      gridLines.push(
        <Rect
          key={`gh${y}`}
          x={0}
          y={y}
          width={CANVAS_W}
          height={0.5}
          fill="rgba(0,0,0,0.07)"
          listening={false}
        />
      );
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div
      style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', height: '100vh', overflow: 'hidden' }}
      onKeyDown={handleKeyDown}
      tabIndex={0}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 'var(--spacing-md)',
          padding: 'var(--spacing-md) var(--spacing-lg)',
          borderBottom: '1px solid var(--color-border)',
          background: 'var(--color-surface)',
        }}
      >
        <button className="btn btn-secondary" onClick={() => setStep('template')}>
          ← Zurück
        </button>
        <h2 style={{ margin: 0 }}>Template-Editor</h2>
        <div style={{ flex: 1 }} />
        <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
          Auf Canvas ziehen um neuen Slot zu erstellen · Entf zum Löschen
        </span>
      </div>

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>

        {/* ── Left panel ─────────────────────────────────────────── */}
        <aside
          style={{
            width: '220px',
            flexShrink: 0,
            padding: 'var(--spacing-md)',
            borderRight: '1px solid var(--color-border)',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--spacing-md)',
          }}
        >
          {/* Template Meta */}
          <div>
            <div className="section-title">Template-Name</div>
            <input
              type="text"
              value={state.name}
              onChange={(e) => setState((s) => ({ ...s, name: e.target.value }))}
              style={{ width: '100%', padding: '6px 8px', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)' }}
            />
          </div>
          <div>
            <div className="section-title">Kategorie</div>
            <input
              type="text"
              value={state.category}
              onChange={(e) => setState((s) => ({ ...s, category: e.target.value }))}
              style={{ width: '100%', padding: '6px 8px', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)' }}
            />
          </div>

          {/* New slot type */}
          <div>
            <div className="section-title">Neuer Slot-Typ</div>
            <div style={{ display: 'flex', gap: 'var(--spacing-xs)' }}>
              {(['image', 'text'] as SlotType[]).map((t) => (
                <button
                  key={t}
                  className={`btn ${newSlotType === t ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ flex: 1 }}
                  onClick={() => setNewSlotType(t)}
                >
                  {t === 'image' ? '🖼 Bild' : '📝 Text'}
                </button>
              ))}
            </div>
          </div>

          {/* Grid settings */}
          <div>
            <div className="section-title">Raster</div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-xs)', marginBottom: '4px', fontSize: '0.875rem' }}>
              <input
                type="checkbox"
                checked={state.snapToGrid}
                onChange={(e) => setState((s) => ({ ...s, snapToGrid: e.target.checked }))}
              />
              Am Raster einrasten
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-xs)', marginBottom: '8px', fontSize: '0.875rem' }}>
              <input
                type="checkbox"
                checked={state.showGrid}
                onChange={(e) => setState((s) => ({ ...s, showGrid: e.target.checked }))}
              />
              Raster anzeigen
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-xs)', fontSize: '0.875rem' }}>
              <span>Größe:</span>
              <select
                value={state.gridSize}
                onChange={(e) => setState((s) => ({ ...s, gridSize: Number(e.target.value) }))}
                style={{ padding: '2px 4px', borderRadius: '4px', border: '1px solid var(--color-border)' }}
              >
                {[2, 5, 10, 20].map((v) => (
                  <option key={v} value={v}>{v}%</option>
                ))}
              </select>
            </div>
          </div>

          {/* Slot count */}
          <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>
            {state.slots.length} Slot{state.slots.length !== 1 ? 's' : ''}
          </div>

          {/* Actions */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-xs)', marginTop: 'auto' }}>
            <button
              className="btn btn-secondary"
              disabled={!state.selectedId}
              onClick={deleteSelected}
            >
              Ausgewählten löschen
            </button>
            <button
              className="btn btn-secondary"
              disabled={state.slots.length === 0}
              onClick={() => setState((s) => ({ ...s, slots: [], selectedId: null }))}
            >
              Alle löschen
            </button>
            <button
              className="btn btn-primary"
              disabled={state.slots.length === 0}
              onClick={handleExport}
            >
              Als JSON exportieren
            </button>
          </div>

          {/* Template sharing */}
          <TemplateShare
            exportedJson={exportJson ?? undefined}
            onImport={(template) => {
              setState({
                name: template.name,
                category: template.category ?? '',
                slots: template.slots.map((s) => ({ ...s, selected: false })),
                selectedId: null,
                showGrid: state.showGrid,
                gridSize: state.gridSize,
                snapToGrid: state.snapToGrid,
              });
              setExportJson(null);
            }}
          />
        </aside>

        {/* ── Canvas ─────────────────────────────────────────────── */}
        <main
          style={{
            flex: 1,
            overflow: 'auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'var(--color-background)',
            padding: 'var(--spacing-xl)',
          }}
        >
          <div style={{ boxShadow: '0 4px 24px rgba(0,0,0,0.15)' }}>
            <Stage
              ref={stageRef}
              width={CANVAS_W}
              height={CANVAS_H}
              onMouseDown={handleStageMouseDown}
              onMouseMove={handleStageMouseMove}
              onMouseUp={handleStageMouseUp}
              style={{ cursor: isDrawing ? 'crosshair' : 'default' }}
            >
              <Layer>
                {/* Page background */}
                <Rect
                  name="background"
                  x={0}
                  y={0}
                  width={CANVAS_W}
                  height={CANVAS_H}
                  fill={PAGE_BG}
                />

                {/* Grid lines */}
                {gridLines}

                {/* Slots */}
                {state.slots.map((slot) => {
                  const x = pctToCanvas(slot.x, CANVAS_W);
                  const y = pctToCanvas(slot.y, CANVAS_H);
                  const w = pctToCanvas(slot.width, CANVAS_W);
                  const h = pctToCanvas(slot.height, CANVAS_H);
                  const isSelected = state.selectedId === slot.id;

                  return (
                    <Rect
                      key={slot.id}
                      id={slot.id}
                      x={x}
                      y={y}
                      width={w}
                      height={h}
                      fill={SLOT_FILL[slot.type]}
                      stroke={isSelected ? '#ef4444' : SLOT_STROKE[slot.type]}
                      strokeWidth={isSelected ? 2 : 1}
                      draggable
                      onClick={() => setState((s) => ({ ...s, selectedId: slot.id }))}
                      onTap={() => setState((s) => ({ ...s, selectedId: slot.id }))}
                      onDragEnd={(e) => handleSlotDragEnd(slot.id, e)}
                      onTransformEnd={(e) => handleTransformEnd(slot.id, e)}
                    />
                  );
                })}

                {/* Slot labels */}
                {state.slots.map((slot) => {
                  const x = pctToCanvas(slot.x, CANVAS_W);
                  const y = pctToCanvas(slot.y, CANVAS_H);
                  return (
                    <KonvaText
                      key={`lbl-${slot.id}`}
                      x={x + 4}
                      y={y + 4}
                      text={slot.type === 'image' ? '🖼' : '📝'}
                      fontSize={14}
                      listening={false}
                    />
                  );
                })}

                {/* Draw preview rect */}
                {isDrawing && drawRect && drawRect.w > 1 && drawRect.h > 1 && (
                  <Rect
                    x={pctToCanvas(drawRect.x, CANVAS_W)}
                    y={pctToCanvas(drawRect.y, CANVAS_H)}
                    width={pctToCanvas(drawRect.w, CANVAS_W)}
                    height={pctToCanvas(drawRect.h, CANVAS_H)}
                    fill={SLOT_FILL[newSlotType]}
                    stroke={SLOT_STROKE[newSlotType]}
                    strokeWidth={1.5}
                    dash={[4, 4]}
                    listening={false}
                  />
                )}

                {/* Transformer for selected slot */}
                <Transformer
                  ref={transformerRef}
                  nodes={
                    state.selectedId && stageRef.current
                      ? [stageRef.current.findOne(`#${state.selectedId}`) as Konva.Node].filter(Boolean)
                      : []
                  }
                  keepRatio={false}
                  boundBoxFunc={(oldBox, newBox) => ({
                    ...newBox,
                    width: Math.max(10, newBox.width),
                    height: Math.max(10, newBox.height),
                  })}
                />
              </Layer>
            </Stage>
          </div>
        </main>

        {/* ── Right panel: slot properties ───────────────────────── */}
        <aside
          style={{
            width: '220px',
            flexShrink: 0,
            padding: 'var(--spacing-md)',
            borderLeft: '1px solid var(--color-border)',
            overflowY: 'auto',
          }}
        >
          {selectedSlot ? (
            <>
              <div className="section-title">Slot-Eigenschaften</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-sm)', fontSize: '0.875rem' }}>
                <label>
                  Typ
                  <select
                    value={selectedSlot.type}
                    onChange={(e) =>
                      setState((s) => ({
                        ...s,
                        slots: s.slots.map((sl) =>
                          sl.id === selectedSlot.id ? { ...sl, type: e.target.value as SlotType } : sl
                        ),
                      }))
                    }
                    style={{ display: 'block', width: '100%', marginTop: '2px', padding: '4px', borderRadius: '4px', border: '1px solid var(--color-border)' }}
                  >
                    <option value="image">Bild</option>
                    <option value="text">Text</option>
                  </select>
                </label>
                {[
                  { label: 'X (%)', key: 'x' as const },
                  { label: 'Y (%)', key: 'y' as const },
                  { label: 'Breite (%)', key: 'width' as const },
                  { label: 'Höhe (%)', key: 'height' as const },
                ].map(({ label, key }) => (
                  <label key={key}>
                    {label}
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={state.gridSize}
                      value={Math.round(selectedSlot[key])}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setState((s) => ({
                          ...s,
                          slots: s.slots.map((sl) =>
                            sl.id === selectedSlot.id ? { ...sl, [key]: val } : sl
                          ),
                        }));
                      }}
                      style={{ display: 'block', width: '100%', marginTop: '2px', padding: '4px', borderRadius: '4px', border: '1px solid var(--color-border)' }}
                    />
                  </label>
                ))}
                {selectedSlot.type === 'image' && (
                  <label>
                    Bild-Fit
                    <select
                      value={selectedSlot.imageFit ?? 'cover'}
                      onChange={(e) =>
                        setState((s) => ({
                          ...s,
                          slots: s.slots.map((sl) =>
                            sl.id === selectedSlot.id ? { ...sl, imageFit: e.target.value as ImageFit } : sl
                          ),
                        }))
                      }
                      style={{ display: 'block', width: '100%', marginTop: '2px', padding: '4px', borderRadius: '4px', border: '1px solid var(--color-border)' }}
                    >
                      <option value="cover">Cover</option>
                      <option value="contain">Contain</option>
                      <option value="fill">Fill</option>
                    </select>
                  </label>
                )}
              </div>
            </>
          ) : (
            <div style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem', textAlign: 'center', marginTop: 'var(--spacing-xl)' }}>
              Slot auswählen um Eigenschaften zu bearbeiten
            </div>
          )}
        </aside>
      </div>

      {/* ── JSON Export Modal ───────────────────────────────────────── */}
      {exportJson && (
        <div
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000,
          }}
          onClick={() => setExportJson(null)}
        >
          <div
            style={{ background: 'var(--color-surface)', borderRadius: 'var(--radius-lg)', padding: 'var(--spacing-xl)', maxWidth: '640px', width: '90vw', maxHeight: '80vh', display: 'flex', flexDirection: 'column', gap: 'var(--spacing-md)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: 0 }}>Template-JSON</h3>
            <pre
              style={{
                flex: 1, overflowY: 'auto', background: 'var(--color-background)', padding: 'var(--spacing-md)',
                borderRadius: 'var(--radius-md)', fontSize: '0.75rem', margin: 0,
              }}
            >
              {exportJson}
            </pre>
            <div style={{ display: 'flex', gap: 'var(--spacing-sm)', justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary" onClick={() => setExportJson(null)}>
                Schließen
              </button>
              <button
                className="btn btn-secondary"
                onClick={() => navigator.clipboard.writeText(exportJson)}
              >
                Kopieren
              </button>
              <button className="btn btn-primary" onClick={handleDownload}>
                Herunterladen
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
