import { Fragment, useState, useRef, useCallback, useLayoutEffect, useMemo } from 'react';
import { Stage, Layer, Rect, Transformer, Text as KonvaText } from 'react-konva';
import type Konva from 'konva';
import { useAppStore } from '../store';
import type { PageTemplate, SlotDefinition, SlotType, ImageFit, SlotAlignment, SlotSizeMatch, SnapGuides, TextStyle } from '@memoryink/core';
import {
  CUSTOM_TEMPLATE_CATEGORY,
  DEFAULT_FONT_FAMILY,
  MM_PER_PT,
  convertUnit,
  normalizeSlotRotation,
  generateId,
  alignSlots,
  distributeSlots,
  matchSlotSize,
  moveSlots,
  newCustomTemplateId,
  selectionToPageIndex,
  slotBounds,
  slotsInRect,
  snapMove,
  snapResize,
  sanitizeTemplateBackground,
  sanitizeTemplateMargin,
  MAX_TEMPLATE_MARGIN,
  COVER_SPREAD_CATEGORY,
  computeCoverGeometry,
  coverGeometryFor,
  isCoverSpreadTemplate,
  COVER_PAGE_INDEX,
} from '@memoryink/core';
import { TemplateShare } from './TemplateShare';
import { PageTemplatePreview } from './PageTemplatePreview';
import { TextStyleControls, DEFAULT_LINE_HEIGHT } from './TextToolbar';

// ============================================
// Types
// ============================================

type EditorSlot = SlotDefinition;

interface EditorState {
  /** Id the template is saved under (`custom-…`) */
  id: string;
  name: string;
  category: string;
  /** Page colour of the template (`#rrggbb`), '' = none (white, or the project's page colour) */
  background: string;
  /** Margin in percent of the page side (0 = none): guide lines, snapping, „In Rand einpassen“ */
  margin: number;
  slots: EditorSlot[];
  /** Selected slots in selection order — the first one is the reference for "same size" */
  selectedIds: string[];
  gridSize: number;
  snapToGrid: boolean;
  /** Snap to edges and centres of the page and the other slots (guide lines) */
  snapToSlots: boolean;
  showGrid: boolean;
}

/** Page formats to design for when no project is open (mm — only the text preview uses the size) */
const FORMATS = [
  { id: 'landscape-4-3', label: '4:3 quer', width: 280, height: 210 },
  { id: 'square', label: 'Quadratisch', width: 210, height: 210 },
  { id: 'a4-portrait', label: 'A4 hoch', width: 210, height: 297 },
  { id: 'a4-landscape', label: 'A4 quer', width: 297, height: 210 },
] as const;

/** Rotation handle: snaps to multiples of 15° */
const ROTATION_SNAPS = Array.from({ length: 24 }, (_, i) => i * 15);
const QUICK_ROTATIONS = [-90, -15, -5, 0, 5, 15, 90];

const PAGE_BG = '#ffffff';
/** Distance (percent of the page) within which a slot snaps to a guide */
const SNAP_THRESHOLD = 1;
const HISTORY_LIMIT = 100;
/** Space around the page in the canvas area (px; padding of the area, the canvas fits inside) */
const CANVAS_PADDING = 32;

type StoredFields = Pick<EditorState, 'id' | 'name' | 'category' | 'background' | 'margin' | 'slots'>;

/** Template as stored (selection and editor options left out) */
function toTemplate(state: StoredFields): PageTemplate {
  const template: PageTemplate = {
    id: state.id,
    name: state.name.trim() || 'Eigene Vorlage',
    category: state.category.trim() || CUSTOM_TEMPLATE_CATEGORY,
    slots: state.slots,
  };
  const background = sanitizeTemplateBackground(state.background);
  if (background) template.background = background;
  const margin = sanitizeTemplateMargin(state.margin);
  if (margin !== undefined) template.margin = margin;
  return template;
}

/** The margin box as an extra snap target (its edges are the margin lines) */
function withMarginBox(others: EditorSlot[], margin: number): EditorSlot[] {
  if (margin <= 0) return others;
  return [...others, { id: '__margin', type: 'image', x: margin, y: margin, width: 100 - 2 * margin, height: 100 - 2 * margin }];
}

/** Comparable content of the editor (to detect unsaved changes) */
const contentKey = (s: StoredFields) => JSON.stringify(toTemplate(s));

/** Slot boxes fitted into the margin box (their common bounding box fills it, proportions per axis) */
function fitIntoMargin(slots: EditorSlot[], ids: ReadonlySet<string>, margin: number): EditorSlot[] {
  const chosen = slots.filter((s) => ids.has(s.id));
  if (chosen.length === 0) return slots;
  const left = Math.min(...chosen.map((s) => s.x));
  const top = Math.min(...chosen.map((s) => s.y));
  const right = Math.max(...chosen.map((s) => s.x + s.width));
  const bottom = Math.max(...chosen.map((s) => s.y + s.height));
  const sx = (100 - 2 * margin) / Math.max(right - left, 0.001);
  const sy = (100 - 2 * margin) / Math.max(bottom - top, 0.001);
  return slots.map((s) =>
    ids.has(s.id)
      ? {
          ...s,
          x: round3(margin + (s.x - left) * sx),
          y: round3(margin + (s.y - top) * sy),
          width: round3(s.width * sx),
          height: round3(s.height * sy),
        }
      : s,
  );
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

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

/** mm with one decimal and a decimal comma */
const mmLabel = (mm: number) => (Math.round(mm * 10) / 10).toString().replace('.', ',');

/** Canvas size for a page of the given aspect ratio in the available area */
function fitCanvas(aspect: number, area: { width: number; height: number }): { width: number; height: number } {
  // `area` is the client size of the canvas area including its padding
  const maxW = Math.max(200, area.width - 2 * CANVAS_PADDING - 1);
  const maxH = Math.max(150, area.height - 2 * CANVAS_PADDING - 1);
  const width = Math.floor(Math.min(maxW, maxH * aspect));
  return { width, height: Math.round(width / aspect) };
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
// Alignment buttons
// ============================================

const icon = (d: string) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d={d} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

const ALIGN_BUTTONS: { value: SlotAlignment; title: string; icon: React.ReactElement }[] = [
  { value: 'left', title: 'Links ausrichten', icon: icon('M2 1v14M4 4h9M4 11h5') },
  { value: 'hcenter', title: 'Waagerecht zentrieren', icon: icon('M8 1v14M3 4h10M5 11h6') },
  { value: 'right', title: 'Rechts ausrichten', icon: icon('M14 1v14M3 4h9M7 11h5') },
  { value: 'top', title: 'Oben ausrichten', icon: icon('M1 2h14M4 4v9M11 4v5') },
  { value: 'vcenter', title: 'Senkrecht zentrieren', icon: icon('M1 8h14M4 3v10M11 5v6') },
  { value: 'bottom', title: 'Unten ausrichten', icon: icon('M1 14h14M4 3v9M11 7v5') },
];

// ============================================
// Component
// ============================================

export function TemplateEditorStep() {
  const {
    pageTemplates,
    builtInPageTemplates,
    customTemplates,
    saveCustomTemplate,
    deleteCustomTemplate,
    templateEditor,
    closeTemplateEditor,
    project,
    selectedPageIndex,
    exportSettings,
  } = useAppStore();

  const builtInIds = useMemo(() => new Set(builtInPageTemplates.map((t) => t.id)), [builtInPageTemplates]);

  /** Editor state for a template: own ones keep their id, built-in ones become a copy */
  const stateFor = useCallback(
    (template: PageTemplate | undefined, base?: Partial<EditorState>): EditorState => {
      const own = template && !builtInIds.has(template.id) && /^[\w-]{1,80}$/.test(template.id);
      return {
        gridSize: 5,
        snapToGrid: true,
        snapToSlots: true,
        showGrid: true,
        ...base,
        id: own ? template.id : newCustomTemplateId(),
        name: template ? (own ? template.name : `${template.name} (Kopie)`) : 'Mein Template',
        category: template?.category && template.category !== CUSTOM_TEMPLATE_CATEGORY ? template.category : CUSTOM_TEMPLATE_CATEGORY,
        background: sanitizeTemplateBackground(template?.background) ?? '',
        margin: sanitizeTemplateMargin(template?.margin) ?? 0,
        slots: template ? template.slots.map((sl) => ({ ...sl })) : [],
        selectedIds: [],
      };
    },
    [builtInIds],
  );

  const [state, setState] = useState<EditorState>(() => {
    if (templateEditor?.templateId) return stateFor(pageTemplates.find((t) => t.id === templateEditor.templateId));
    // a new layout for the cover designed as one surface is a cover surface layout
    const forSurface = templateEditor?.returnStep === 'edit' && selectedPageIndex === 0 && project?.coverSpread === true;
    return { ...stateFor(undefined), ...(forSurface && { category: COVER_SPREAD_CATEGORY }) };
  });
  const stateRef = useRef(state);
  stateRef.current = state;
  /** Content as last saved / loaded — leaving or loading another template asks if it differs */
  const [savedKey, setSavedKey] = useState(() => (templateEditor?.templateId ? contentKey(state) : contentKey({ ...state, slots: [] })));
  const dirty = contentKey(state) !== savedKey;
  const [savedNote, setSavedNote] = useState<string | null>(null);

  const [newSlotType, setNewSlotType] = useState<SlotType>('image');
  const [isDrawing, setIsDrawing] = useState(false);
  const [drawStart, setDrawStart] = useState<{ x: number; y: number } | null>(null);
  const [drawRect, setDrawRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  /** Shift-drag on the background: rubber band selection instead of a new slot */
  const [selecting, setSelecting] = useState<{ additive: boolean } | null>(null);
  const [exportJson, setExportJson] = useState<string | null>(null);
  /** Guide lines shown while a slot snaps */
  const [guides, setGuides] = useState<SnapGuides>({ x: [], y: [] });

  const transformerRef = useRef<Konva.Transformer>(null);
  const stageRef = useRef<Konva.Stage>(null);

  // ── Page format and canvas size ─────────────────────────────────────────

  const [formatId, setFormatId] = useState<string>(FORMATS[0].id);
  const format = FORMATS.find((f) => f.id === formatId) ?? FORMATS[0];
  const pageAspect = project ? project.size.width / project.size.height : format.width / format.height;
  /** Cover of the project (or of the chosen format, with an example spine) */
  const coverGeo = useMemo(
    () =>
      project
        ? coverGeometryFor(project, exportSettings)
        : computeCoverGeometry({ pageWidth: format.width, pageHeight: format.height, bleed: 3, contentPageCount: 24, withCropMarks: false }),
    [project, exportSettings, format.width, format.height],
  );
  /** Cover surface layout: designed on the whole cover (back | spine | front) */
  const surface = isCoverSpreadTemplate(state) ? coverGeo : null;
  const coverAspect = coverGeo.trimWidth / coverGeo.trimHeight;
  const aspect = surface ? coverAspect : pageAspect;
  /** Page width in mm — font sizes (pt) of the text preview are relative to it */
  const pageWidthMm = surface ? surface.trimWidth : project ? convertUnit(project.size.width, project.size.unit, 'mm') : format.width;
  /** Spine of a cover surface layout in % of the surface width */
  const spinePct = surface
    ? { x: ((surface.spine.x - surface.trimBox.x) / surface.trimWidth) * 100, width: (surface.spine.width / surface.trimWidth) * 100 }
    : null;
  /** Thumbnail aspect of a template in the library: cover surface layouts are wide */
  const thumbAspect = (t: PageTemplate) => (isCoverSpreadTemplate(t) ? coverAspect : pageAspect);
  const areaRef = useRef<HTMLElement>(null);
  const [area, setArea] = useState({ width: 700, height: 560 });
  // measured before the first paint, so the canvas does not jump after it appeared
  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const update = (width: number, height: number) =>
      setArea((a) => (Math.abs(a.width - width) < 1 && Math.abs(a.height - height) < 1 ? a : { width, height }));
    update(el.clientWidth, el.clientHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => update(el.clientWidth, el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { width: CANVAS_W, height: CANVAS_H } = fitCanvas(aspect, area);

  // The Transformer follows the selection once the slot nodes exist (a new slot is selected in
  // the same render that creates its node)
  useLayoutEffect(() => {
    const tr = transformerRef.current;
    const stage = stageRef.current;
    if (!tr || !stage) return;
    const nodes = state.selectedIds.map((id) => stage.findOne(`#${id}`)).filter((n): n is Konva.Node => !!n);
    tr.nodes(nodes);
    tr.getLayer()?.batchDraw();
  }, [state.selectedIds, state.slots, CANVAS_W, CANVAS_H]);

  // ── Undo / redo (slots only; selection and options are not undone) ───────

  const history = useRef<{ past: EditorSlot[][]; future: EditorSlot[][]; last?: { key: string; at: number } }>({ past: [], future: [] });
  const [, setHistoryVersion] = useState(0);

  /** Remember the slots before a change; changes with the same `key` within a second form one step */
  const record = useCallback((key?: string) => {
    const h = history.current;
    const now = Date.now();
    if (key && h.last?.key === key && now - h.last.at < 1000) {
      h.last.at = now;
      return;
    }
    h.last = key ? { key, at: now } : undefined;
    h.past.push(stateRef.current.slots);
    if (h.past.length > HISTORY_LIMIT) h.past.shift();
    h.future = [];
    setHistoryVersion((v) => v + 1);
  }, []);

  const undo = useCallback(() => {
    const h = history.current;
    const previous = h.past.pop();
    if (!previous) return;
    h.future.push(stateRef.current.slots);
    h.last = undefined;
    setState((s) => ({ ...s, slots: previous, selectedIds: s.selectedIds.filter((id) => previous.some((sl) => sl.id === id)) }));
    setHistoryVersion((v) => v + 1);
  }, []);

  const redo = useCallback(() => {
    const h = history.current;
    const next = h.future.pop();
    if (!next) return;
    h.past.push(stateRef.current.slots);
    h.last = undefined;
    setState((s) => ({ ...s, slots: next, selectedIds: s.selectedIds.filter((id) => next.some((sl) => sl.id === id)) }));
    setHistoryVersion((v) => v + 1);
  }, []);

  const resetHistory = () => {
    history.current = { past: [], future: [] };
    setHistoryVersion((v) => v + 1);
  };

  // ── Selected slot ───────────────────────────────────────────────────────

  const selectedSlot = state.selectedIds.length === 1
    ? state.slots.find((s) => s.id === state.selectedIds[0]) ?? null
    : null;
  const selectionCount = state.selectedIds.length;

  /** Click on a slot: select it alone, or toggle it with Shift/Ctrl/Cmd */
  const selectSlot = useCallback((id: string, additive: boolean) => {
    setState((s) => {
      if (!additive) return s.selectedIds.length === 1 && s.selectedIds[0] === id ? s : { ...s, selectedIds: [id] };
      return s.selectedIds.includes(id)
        ? { ...s, selectedIds: s.selectedIds.filter((x) => x !== id) }
        : { ...s, selectedIds: [...s.selectedIds, id] };
    });
  }, []);

  const updateSelected = useCallback(
    (fn: (slots: EditorSlot[], ids: string[]) => EditorSlot[], key?: string) => {
      const next = fn(stateRef.current.slots, stateRef.current.selectedIds);
      if (next === stateRef.current.slots) return;
      record(key);
      setState((s) => ({ ...s, slots: fn(s.slots, s.selectedIds) }));
    },
    [record],
  );

  /** Change one slot (property panel); typing in one field forms one undo step */
  const updateSlot = useCallback(
    (id: string, patch: Partial<EditorSlot>, key: string) => {
      record(`${id}:${key}`);
      setState((s) => ({ ...s, slots: s.slots.map((sl) => (sl.id === id ? { ...sl, ...patch } : sl)) }));
    },
    [record],
  );

  const setRotation = useCallback(
    (id: string, degrees: number) => {
      const rotation = normalizeSlotRotation(degrees);
      record(`${id}:rotation`);
      setState((s) => ({
        ...s,
        slots: s.slots.map((sl) => {
          if (sl.id !== id) return sl;
          const next: EditorSlot = { ...sl, rotation };
          if (!rotation) delete next.rotation;
          return next;
        }),
      }));
    },
    [record],
  );

  /** Merge into the slot's text preset (`undefined` values remove a key, `null` the whole preset) */
  const setTextStyle = useCallback(
    (id: string, patch: Partial<TextStyle> | null) => {
      record(patch ? `${id}:textStyle:${Object.keys(patch).join()}` : undefined);
      setState((s) => ({
        ...s,
        slots: s.slots.map((sl) => {
          if (sl.id !== id) return sl;
          const style: Record<string, unknown> = patch ? { ...sl.textStyle, ...patch } : {};
          for (const k of Object.keys(style)) if (style[k] === undefined) delete style[k];
          const next: EditorSlot = { ...sl, textStyle: style as TextStyle };
          if (Object.keys(style).length === 0) delete next.textStyle;
          return next;
        }),
      }));
    },
    [record],
  );

  // ── Drawing new slot ────────────────────────────────────────────────────

  const handleStageMouseDown = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => {
      // Only start drawing if clicking on the background
      if (e.target !== e.target.getStage() && e.target.name() !== 'background') return;

      const pos = e.target.getStage()!.getPointerPosition()!;
      const additive = e.evt.shiftKey || e.evt.ctrlKey || e.evt.metaKey;
      if (additive) {
        // rubber band selection (the rectangle is not snapped)
        const x = canvasToPct(pos.x, CANVAS_W);
        const y = canvasToPct(pos.y, CANVAS_H);
        setDrawStart({ x, y });
        setDrawRect({ x, y, w: 0, h: 0 });
        setSelecting({ additive: true });
        return;
      }
      setState((s) => (s.selectedIds.length === 0 ? s : { ...s, selectedIds: [] }));
      const x = state.snapToGrid ? snap(canvasToPct(pos.x, CANVAS_W), state.gridSize) : canvasToPct(pos.x, CANVAS_W);
      const y = state.snapToGrid ? snap(canvasToPct(pos.y, CANVAS_H), state.gridSize) : canvasToPct(pos.y, CANVAS_H);
      setDrawStart({ x, y });
      setIsDrawing(true);
    },
    [state.snapToGrid, state.gridSize, CANVAS_W, CANVAS_H]
  );

  const handleStageMouseMove = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => {
      if ((!isDrawing && !selecting) || !drawStart) return;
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
    [isDrawing, selecting, drawStart, CANVAS_W, CANVAS_H]
  );

  const handleStageMouseUp = useCallback(() => {
    if (selecting) {
      const rect = drawRect;
      setSelecting(null);
      setDrawStart(null);
      setDrawRect(null);
      if (!rect) return;
      setState((s) => {
        const hit = slotsInRect(s.slots, { x: rect.x, y: rect.y, width: rect.w, height: rect.h });
        return { ...s, selectedIds: [...s.selectedIds, ...hit.filter((id) => !s.selectedIds.includes(id))] };
      });
      return;
    }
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
      x: state.snapToGrid ? snap(drawRect.x, g) : round3(drawRect.x),
      y: state.snapToGrid ? snap(drawRect.y, g) : round3(drawRect.y),
      width: state.snapToGrid ? Math.max(g, snap(drawRect.w, g)) : round3(drawRect.w),
      height: state.snapToGrid ? Math.max(g, snap(drawRect.h, g)) : round3(drawRect.h),
      imageFit: newSlotType === 'image' ? 'cover' : undefined,
    };

    record();
    setState((s) => ({
      ...s,
      slots: [...s.slots, newSlot],
      selectedIds: [newSlot.id],
    }));
    setIsDrawing(false);
    setDrawStart(null);
    setDrawRect(null);
  }, [isDrawing, selecting, drawRect, newSlotType, state.gridSize, state.snapToGrid, record]);

  // ── Slot drag ──────────────────────────────────────────────────────────
  // Dragging a selected slot moves the whole selection (Konva drags the other nodes of the
  // Transformer along). Each node's dragBoundFunc applies the same snap shift: the bounding box
  // of the moved slots snaps to guides (page, other slots), otherwise to the grid.

  const dragRef = useRef<{ ids: string[]; start: Map<string, { x: number; y: number }>; box: { x: number; y: number; width: number; height: number } } | null>(null);

  const setGuidesIfChanged = useCallback((next: SnapGuides) => {
    setGuides((g) => (g.x.join() === next.x.join() && g.y.join() === next.y.join() ? g : next));
  }, []);

  const handleSlotDragStart = useCallback((id: string) => {
    const s = stateRef.current;
    const ids = s.selectedIds.includes(id) ? s.selectedIds : [id];
    const moving = s.slots.filter((sl) => ids.includes(sl.id));
    dragRef.current = {
      ids,
      start: new Map(moving.map((sl) => [sl.id, { x: sl.x, y: sl.y }])),
      box: slotBounds(moving)!,
    };
    record();
    // a slot outside the selection is dragged alone
    if (!s.selectedIds.includes(id)) setState((st) => ({ ...st, selectedIds: [id] }));
  }, [record]);

  const dragBound = useCallback(
    (id: string, pos: { x: number; y: number }) => {
      const drag = dragRef.current;
      const start = drag?.start.get(id);
      if (!drag || !start) return pos;
      const s = stateRef.current;
      const self = s.slots.find((sl) => sl.id === id);
      if (!self) return pos;
      // nodes are positioned at their centre (rotation around the middle)
      const halfW = pctToCanvas(self.width, CANVAS_W) / 2;
      const halfH = pctToCanvas(self.height, CANVAS_H) / 2;
      const { box } = drag;
      // proposed shift of the whole selection, kept on the page
      let dx = canvasToPct(pos.x - halfW, CANVAS_W) - start.x;
      let dy = canvasToPct(pos.y - halfH, CANVAS_H) - start.y;
      dx = Math.min(Math.max(dx, -box.x), 100 - box.x - box.width);
      dy = Math.min(Math.max(dy, -box.y), 100 - box.y - box.height);
      const others = withMarginBox(s.slots.filter((sl) => !drag.ids.includes(sl.id)), s.margin);
      const snapped = snapMove(
        { ...box, x: box.x + dx, y: box.y + dy },
        others,
        s.snapToSlots ? SNAP_THRESHOLD : 0,
        s.snapToGrid ? s.gridSize : 0,
      );
      setGuidesIfChanged({ x: snapped.x, y: snapped.y });
      return {
        x: pctToCanvas(round3(start.x + dx + snapped.dx), CANVAS_W) + halfW,
        y: pctToCanvas(round3(start.y + dy + snapped.dy), CANVAS_H) + halfH,
      };
    },
    [CANVAS_W, CANVAS_H, setGuidesIfChanged],
  );

  const handleSlotDragEnd = useCallback(
    (id: string, e: Konva.KonvaEventObject<DragEvent>) => {
      const node = e.target;
      const x = round3(canvasToPct(node.x() - node.width() / 2, CANVAS_W));
      const y = round3(canvasToPct(node.y() - node.height() / 2, CANVAS_H));
      setGuidesIfChanged({ x: [], y: [] });
      setState((s) => ({
        ...s,
        slots: s.slots.map((sl) => (sl.id === id ? { ...sl, x, y } : sl)),
      }));
    },
    [CANVAS_W, CANVAS_H, setGuidesIfChanged]
  );

  // ── Resize ───────────────────────────────────────────────────────────────

  /** Snap the edges the Transformer moves (box of the whole selection, in canvas pixels) */
  const transformBound = useCallback(
    (oldBox: { x: number; y: number; width: number; height: number; rotation: number }, newBox: typeof oldBox) => {
      const minPx = 10;
      if (newBox.width < minPx || newBox.height < minPx) return oldBox;
      // rotated (or being rotated): the guides only work for upright boxes
      if (Math.abs(newBox.rotation) > 1e-6 || Math.abs(oldBox.rotation) > 1e-6) {
        setGuidesIfChanged({ x: [], y: [] });
        return newBox;
      }
      const s = stateRef.current;
      const eps = 0.01;
      const edges = {
        left: Math.abs(newBox.x - oldBox.x) > eps,
        right: Math.abs(newBox.x + newBox.width - (oldBox.x + oldBox.width)) > eps,
        top: Math.abs(newBox.y - oldBox.y) > eps,
        bottom: Math.abs(newBox.y + newBox.height - (oldBox.y + oldBox.height)) > eps,
      };
      const others = withMarginBox(s.slots.filter((sl) => !s.selectedIds.includes(sl.id)), s.margin);
      const pct = {
        x: canvasToPct(newBox.x, CANVAS_W),
        y: canvasToPct(newBox.y, CANVAS_H),
        width: canvasToPct(newBox.width, CANVAS_W),
        height: canvasToPct(newBox.height, CANVAS_H),
      };
      const snapped = snapResize(
        pct,
        edges,
        others,
        s.snapToSlots ? SNAP_THRESHOLD : 0,
        s.snapToGrid ? s.gridSize : 1,
        s.snapToGrid ? s.gridSize : 0,
      );
      setGuidesIfChanged(snapped.guides);
      return {
        ...newBox,
        x: pctToCanvas(snapped.x, CANVAS_W),
        y: pctToCanvas(snapped.y, CANVAS_H),
        width: pctToCanvas(snapped.width, CANVAS_W),
        height: pctToCanvas(snapped.height, CANVAS_H),
      };
    },
    [CANVAS_W, CANVAS_H, setGuidesIfChanged],
  );

  const handleTransformEnd = useCallback(
    (id: string, e: Konva.KonvaEventObject<Event>) => {
      const node = e.target;
      const scaleX = node.scaleX();
      const scaleY = node.scaleY();
      node.scaleX(1);
      node.scaleY(1);

      // the node sits at its centre: the box keeps it, whatever the rotation
      const w = node.width() * scaleX;
      const h = node.height() * scaleY;
      const x = round3(canvasToPct(node.x() - w / 2, CANVAS_W));
      const y = round3(canvasToPct(node.y() - h / 2, CANVAS_H));
      const width = round3(canvasToPct(w, CANVAS_W));
      const height = round3(canvasToPct(h, CANVAS_H));
      const rotation = normalizeSlotRotation(node.rotation());
      setGuidesIfChanged({ x: [], y: [] });

      setState((s) => ({
        ...s,
        slots: s.slots.map((sl) => {
          if (sl.id !== id) return sl;
          const next: EditorSlot = { ...sl, x, y, width, height, rotation };
          if (!rotation) delete next.rotation;
          return next;
        }),
      }));
    },
    [CANVAS_W, CANVAS_H, setGuidesIfChanged]
  );

  // ── Delete selected slot ─────────────────────────────────────────────────

  const deleteSelected = useCallback(() => {
    if (stateRef.current.selectedIds.length === 0) return;
    record();
    setState((s) => ({
      ...s,
      slots: s.slots.filter((sl) => !s.selectedIds.includes(sl.id)),
      selectedIds: [],
    }));
  }, [record]);

  // ── Save, load, leave ────────────────────────────────────────────────────

  const editPageIndex = project && templateEditor?.returnStep === 'edit' ? selectionToPageIndex(selectedPageIndex) : null;
  /** Only a layout of the right kind can be applied: surface layouts to the cover surface, others to pages */
  const pageIsSurface = editPageIndex === COVER_PAGE_INDEX && project?.coverSpread === true;
  const canApply = editPageIndex !== null && pageIsSurface === (surface !== null);

  const save = useCallback(
    (applyToPage: boolean) => {
      const template = toTemplate(stateRef.current);
      saveCustomTemplate(template, applyToPage && editPageIndex !== null ? { applyToPageIndex: editPageIndex } : undefined);
      setSavedKey(contentKey(stateRef.current));
      if (applyToPage) {
        closeTemplateEditor();
        return;
      }
      setSavedNote(`„${template.name}“ gespeichert`);
      setTimeout(() => setSavedNote(null), 2500);
    },
    [saveCustomTemplate, closeTemplateEditor, editPageIndex],
  );

  const confirmDiscard = () => !dirty || window.confirm('Ungespeicherte Änderungen an der Vorlage verwerfen?');

  const load = (template: PageTemplate | undefined): boolean => {
    if (!confirmDiscard()) return false;
    const next = stateFor(template, {
      gridSize: state.gridSize,
      snapToGrid: state.snapToGrid,
      snapToSlots: state.snapToSlots,
      showGrid: state.showGrid,
    });
    setState(next);
    setSavedKey(template ? contentKey(next) : contentKey({ ...next, slots: [] }));
    setExportJson(null);
    resetHistory();
    return true;
  };

  const leave = () => {
    if (confirmDiscard()) closeTemplateEditor();
  };

  // ── Export as JSON ──────────────────────────────────────────────────────

  const handleExport = useCallback(() => {
    setExportJson(JSON.stringify(toTemplate(state), null, 2));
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

  // ── Keyboard: Delete, Ctrl+A, Ctrl+Z/Y, Escape, arrow keys ───────────────

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // typing in the name, category or property fields must not touch the slots
      const target = e.target as HTMLElement;
      if (target.closest('input, select, textarea')) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && key === 'y') {
        e.preventDefault();
        redo();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSelected();
      } else if (mod && key === 'a') {
        e.preventDefault();
        setState((s) => ({ ...s, selectedIds: s.slots.map((sl) => sl.id) }));
      } else if (e.key === 'Escape') {
        setState((s) => ({ ...s, selectedIds: [] }));
      } else if (e.key.startsWith('Arrow') && state.selectedIds.length > 0) {
        e.preventDefault();
        // 1 % per key, with Shift one grid step
        const step = e.shiftKey ? state.gridSize : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        updateSelected((slots, ids) => moveSlots(slots, ids, dx, dy), 'arrow');
      }
    },
    [deleteSelected, updateSelected, undo, redo, state.selectedIds.length, state.gridSize]
  );

  const align = (alignment: SlotAlignment) => updateSelected((slots, ids) => alignSlots(slots, ids, alignment));
  const matchSize = (match: SlotSizeMatch) => updateSelected((slots, ids) => matchSlotSize(slots, ids, match));

  const canUndo = history.current.past.length > 0;
  const canRedo = history.current.future.length > 0;
  const libraryHasCurrent = customTemplates.some((t) => t.id === state.id);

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
        <button className="btn btn-secondary" onClick={leave}>
          ← Zurück
        </button>
        <h2 style={{ margin: 0, whiteSpace: 'nowrap' }}>Template-Editor</h2>
        <button className="btn btn-secondary btn-icon" data-testid="template-undo" title="Rückgängig (Strg+Z)" disabled={!canUndo} onClick={undo}>
          ↶
        </button>
        <button className="btn btn-secondary btn-icon" data-testid="template-redo" title="Wiederholen (Strg+Umschalt+Z)" disabled={!canRedo} onClick={redo}>
          ↷
        </button>
        {dirty && (
          <span data-testid="template-dirty" style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
            Nicht gespeichert
          </span>
        )}
        {savedNote && (
          <span role="status" style={{ fontSize: '0.8rem', color: 'var(--color-success, #16a34a)' }}>
            {savedNote}
          </span>
        )}
        <div style={{ flex: 1 }} />
        <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
          Auf Canvas ziehen: neuer Slot · Shift-Klick/Shift-Ziehen: mehrere wählen · Pfeiltasten: verschieben · Entf: löschen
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
              disabled={surface !== null}
              style={{ width: '100%', padding: '6px 8px', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)' }}
            />
            <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-xs)', fontSize: '0.875rem', marginTop: '6px' }}>
              <input
                type="checkbox"
                data-testid="template-cover-spread"
                checked={surface !== null}
                onChange={(e) => setState((s) => ({ ...s, category: e.target.checked ? COVER_SPREAD_CATEGORY : CUSTOM_TEMPLATE_CATEGORY }))}
              />
              Umschlag-Layout (Rückseite | Rücken | Vorderseite)
            </label>
          </div>

          {/* Page: colour and margin of the template */}
          <div data-testid="template-page-settings">
            <div className="section-title">Seite</div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-xs)', fontSize: '0.875rem', marginBottom: '6px' }}>
              <input
                type="checkbox"
                data-testid="template-background-toggle"
                checked={state.background !== ''}
                onChange={(e) => setState((s) => ({ ...s, background: e.target.checked ? s.background || '#f5f0e6' : '' }))}
              />
              Eigene Seitenfarbe
              {state.background !== '' && (
                <input
                  type="color"
                  aria-label="Seitenfarbe der Vorlage"
                  data-testid="template-background"
                  value={state.background}
                  onChange={(e) => setState((s) => ({ ...s, background: e.target.value }))}
                  style={{ marginLeft: 'auto', width: '40px', height: '24px', padding: 0, border: 'none' }}
                />
              )}
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-xs)', fontSize: '0.875rem' }}>
              Rand
              <input
                type="number"
                data-testid="template-margin"
                min={0}
                max={MAX_TEMPLATE_MARGIN}
                step={0.5}
                value={state.margin}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setState((s) => ({ ...s, margin: Number.isFinite(v) ? Math.min(Math.max(v, 0), MAX_TEMPLATE_MARGIN) : 0 }));
                }}
                style={{ width: '64px', padding: '2px 6px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-border)' }}
              />
              %
              {state.margin > 0 && (
                <span style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem' }}>
                  ≈ {((pageWidthMm * state.margin) / 100).toFixed(1).replace('.', ',')} mm
                </span>
              )}
            </label>
            {state.margin > 0 && (
              <button
                className="btn btn-secondary"
                data-testid="fit-into-margin"
                style={{ width: '100%', marginTop: '6px', fontSize: '0.8rem' }}
                disabled={state.slots.length === 0}
                title="Ausgewählte Plätze (ohne Auswahl: alle) so skalieren, dass sie den Rand ausfüllen"
                onClick={() => {
                  record();
                  setState((s) => {
                    const ids = new Set(s.selectedIds.length > 0 ? s.selectedIds : s.slots.map((sl) => sl.id));
                    return { ...s, slots: fitIntoMargin(s.slots, ids, s.margin) };
                  });
                }}
              >
                In Rand einpassen
              </button>
            )}
            <div style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem', marginTop: '4px' }}>
              Die Seitenfarbe gilt, solange eine Seite keine eigene hat. Der Rand ist nur eine Hilfslinie (wird nicht gedruckt).
            </div>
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

          {/* Page format */}
          <div>
            <div className="section-title">Seitenformat</div>
            {project ? (
              <div data-testid="template-format" style={{ fontSize: '0.875rem' }}>
                {project.size.width} × {project.size.height} {project.size.unit} (Projekt)
              </div>
            ) : (
              <select
                data-testid="template-format"
                value={formatId}
                onChange={(e) => setFormatId(e.target.value)}
                style={{ width: '100%', padding: '4px', borderRadius: '4px', border: '1px solid var(--color-border)' }}
              >
                {FORMATS.map((f) => (
                  <option key={f.id} value={f.id}>{f.label}</option>
                ))}
              </select>
            )}
            {surface && (
              <div data-testid="template-surface-size" style={{ fontSize: '0.875rem', marginTop: '4px' }}>
                Umschlag: {mmLabel(surface.trimWidth)} × {mmLabel(surface.trimHeight)} mm, Rücken {mmLabel(surface.spineWidth)} mm
                {!project && ' (Beispiel)'}
              </div>
            )}
            <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', margin: '4px 0 0' }}>
              {surface
                ? 'Plätze werden in Prozent des ganzen Umschlags gespeichert; die Rückenbreite hängt von der Seitenzahl ab.'
                : 'Plätze werden in Prozent der Seite gespeichert und passen zu jedem Format.'}
            </p>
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
            <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-xs)', marginBottom: '8px', fontSize: '0.875rem' }}>
              <input
                type="checkbox"
                data-testid="snap-to-slots"
                checked={state.snapToSlots}
                onChange={(e) => setState((s) => ({ ...s, snapToSlots: e.target.checked }))}
              />
              An Plätzen einrasten (Hilfslinien)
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
              className="btn btn-primary"
              data-testid="template-save"
              disabled={state.slots.length === 0}
              onClick={() => save(false)}
              title="In „Meine Vorlagen“ speichern – in allen Projekten verfügbar"
            >
              {libraryHasCurrent ? 'Vorlage speichern' : 'In meinen Vorlagen speichern'}
            </button>
            {canApply && (
              <button
                className="btn btn-primary"
                data-testid="template-save-apply"
                disabled={state.slots.length === 0}
                onClick={() => save(true)}
              >
                Speichern &amp; auf Seite anwenden
              </button>
            )}
            <button
              className="btn btn-secondary"
              disabled={selectionCount === 0}
              onClick={deleteSelected}
            >
              {selectionCount > 1 ? `${selectionCount} Ausgewählte löschen` : 'Ausgewählten löschen'}
            </button>
            <button
              className="btn btn-secondary"
              disabled={state.slots.length === 0}
              onClick={() => {
                record();
                setState((s) => ({ ...s, slots: [], selectedIds: [] }));
              }}
            >
              Alle löschen
            </button>
            <button className="btn btn-secondary" data-testid="template-new" onClick={() => load(undefined)}>
              Neue Vorlage
            </button>
            <button
              className="btn btn-secondary"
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
              // an imported template is new until it is saved (a built-in id gets a new one)
              if (load({ ...template, category: template.category ?? CUSTOM_TEMPLATE_CATEGORY })) setSavedKey('');
            }}
          />

          {/* Own templates (library) */}
          <div data-testid="template-library">
            <div className="section-title">Meine Vorlagen ({customTemplates.length})</div>
            {customTemplates.length === 0 ? (
              <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', margin: 0 }}>
                Noch keine gespeichert. Gespeicherte Vorlagen stehen im Seiten-Editor unter „Seiten-Layout“ bereit.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {customTemplates.map((t) => (
                  <div
                    key={t.id}
                    className={`template-library-item ${t.id === state.id ? 'selected' : ''}`}
                    data-testid="template-library-item"
                  >
                    <button className="template-library-open" onClick={() => t.id !== state.id && load(t)} title="Bearbeiten">
                      <span style={{ width: 36, flexShrink: 0 }}>
                        <PageTemplatePreview template={t} width={36} height={Math.round(36 / thumbAspect(t))} />
                      </span>
                      <span className="template-library-name">{t.name}</span>
                    </button>
                    <button
                      className="btn btn-secondary btn-icon"
                      title="Aus „Meine Vorlagen“ löschen (Projekte, die sie nutzen, behalten ihre Kopie)"
                      aria-label={`${t.name} löschen`}
                      onClick={() => {
                        if (window.confirm(`Vorlage „${t.name}“ aus „Meine Vorlagen“ löschen?`)) deleteCustomTemplate(t.id);
                      }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>

        {/* ── Canvas ─────────────────────────────────────────────── */}
        <main
          ref={areaRef}
          style={{
            flex: 1,
            minWidth: 0,
            overflow: 'auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'var(--color-background)',
            padding: CANVAS_PADDING,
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
                  fill={state.background || PAGE_BG}
                />

                {/* Margin (guide only, not printed) */}
                {state.margin > 0 && (
                  <Rect
                    name="margin-guide"
                    x={pctToCanvas(state.margin, CANVAS_W)}
                    y={pctToCanvas(state.margin, CANVAS_H)}
                    width={pctToCanvas(100 - 2 * state.margin, CANVAS_W)}
                    height={pctToCanvas(100 - 2 * state.margin, CANVAS_H)}
                    stroke="#0ea5e9"
                    strokeWidth={1}
                    dash={[6, 4]}
                    listening={false}
                  />
                )}

                {/* Spine of a cover surface layout (guide only) */}
                {spinePct && (
                  <>
                    <Rect
                      name="spine-guide"
                      x={pctToCanvas(spinePct.x, CANVAS_W)}
                      y={0}
                      width={Math.max(1, pctToCanvas(spinePct.width, CANVAS_W))}
                      height={CANVAS_H}
                      fill="rgba(14,165,233,0.12)"
                      stroke="#0ea5e9"
                      strokeWidth={1}
                      dash={[4, 4]}
                      listening={false}
                    />
                    <KonvaText text="Rückseite" x={8} y={CANVAS_H - 20} fontSize={12} fill="#0ea5e9" listening={false} />
                    <KonvaText
                      text="Vorderseite"
                      x={pctToCanvas(spinePct.x + spinePct.width, CANVAS_W) + 8}
                      y={CANVAS_H - 20}
                      fontSize={12}
                      fill="#0ea5e9"
                      listening={false}
                    />
                  </>
                )}

                {/* Grid lines */}
                {gridLines}

                {/* Slots */}
                {state.slots.map((slot) => {
                  const x = pctToCanvas(slot.x, CANVAS_W);
                  const y = pctToCanvas(slot.y, CANVAS_H);
                  const w = pctToCanvas(slot.width, CANVAS_W);
                  const h = pctToCanvas(slot.height, CANVAS_H);
                  const isSelected = state.selectedIds.includes(slot.id);

                  return (
                    <Rect
                      key={slot.id}
                      id={slot.id}
                      x={x + w / 2}
                      y={y + h / 2}
                      offsetX={w / 2}
                      offsetY={h / 2}
                      rotation={slot.rotation ?? 0}
                      width={w}
                      height={h}
                      fill={SLOT_FILL[slot.type]}
                      stroke={isSelected ? '#ef4444' : SLOT_STROKE[slot.type]}
                      strokeWidth={isSelected ? 2 : 1}
                      draggable
                      onClick={(e) => selectSlot(slot.id, e.evt.shiftKey || e.evt.ctrlKey || e.evt.metaKey)}
                      onTap={() => selectSlot(slot.id, false)}
                      dragBoundFunc={(pos) => dragBound(slot.id, pos)}
                      onDragStart={() => handleSlotDragStart(slot.id)}
                      onDragEnd={(e) => handleSlotDragEnd(slot.id, e)}
                      onTransformEnd={(e) => handleTransformEnd(slot.id, e)}
                    />
                  );
                })}

                {/* Slot labels and the text preset as a sample */}
                {state.slots.map((slot) => {
                  const w = pctToCanvas(slot.width, CANVAS_W);
                  const h = pctToCanvas(slot.height, CANVAS_H);
                  const centre = {
                    x: pctToCanvas(slot.x, CANVAS_W) + w / 2,
                    y: pctToCanvas(slot.y, CANVAS_H) + h / 2,
                    rotation: slot.rotation ?? 0,
                    listening: false,
                  };
                  const ts: TextStyle = slot.textStyle ?? {};
                  const fontStyle = [ts.fontStyle === 'italic' ? 'italic' : '', ts.fontWeight === 'bold' ? 'bold' : ''].join(' ').trim() || 'normal';
                  return (
                    <Fragment key={`lbl-${slot.id}`}>
                      {slot.type === 'text' && (
                        <KonvaText
                          {...centre}
                          name="text-sample"
                          offsetX={w / 2}
                          offsetY={h / 2}
                          width={w}
                          height={h}
                          text="Beispieltext"
                          fontFamily={ts.fontFamily ?? DEFAULT_FONT_FAMILY}
                          fontSize={Math.max(4, (((ts.fontSize ?? 12) * MM_PER_PT) / pageWidthMm) * CANVAS_W)}
                          fontStyle={fontStyle}
                          fill={ts.color ?? '#1e293b'}
                          align={ts.align ?? 'center'}
                          verticalAlign={ts.verticalAlign ?? 'middle'}
                          lineHeight={ts.lineHeight ?? DEFAULT_LINE_HEIGHT}
                          opacity={0.75}
                          wrap="word"
                          ellipsis
                        />
                      )}
                      <KonvaText
                        {...centre}
                        offsetX={w / 2 - 4}
                        offsetY={h / 2 - 4}
                        text={slot.type === 'image' ? '🖼' : '📝'}
                        fontSize={14}
                      />
                    </Fragment>
                  );
                })}

                {/* Draw preview rect */}
                {/* Rubber band selection */}
                {selecting && drawRect && (
                  <Rect
                    x={pctToCanvas(drawRect.x, CANVAS_W)}
                    y={pctToCanvas(drawRect.y, CANVAS_H)}
                    width={pctToCanvas(drawRect.w, CANVAS_W)}
                    height={pctToCanvas(drawRect.h, CANVAS_H)}
                    fill="rgba(59,130,246,0.08)"
                    stroke="#3b82f6"
                    strokeWidth={1}
                    dash={[3, 3]}
                    listening={false}
                  />
                )}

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

                {/* Snap guides */}
                {guides.x.map((gx) => (
                  <Rect key={`sx${gx}`} name="snap-guide" x={pctToCanvas(gx, CANVAS_W) - 0.5} y={0} width={1} height={CANVAS_H} fill="#ec4899" listening={false} />
                ))}
                {guides.y.map((gy) => (
                  <Rect key={`sy${gy}`} name="snap-guide" x={0} y={pctToCanvas(gy, CANVAS_H) - 0.5} width={CANVAS_W} height={1} fill="#ec4899" listening={false} />
                ))}

                {/* Transformer for selected slot */}
                <Transformer
                  ref={transformerRef}
                  keepRatio={false}
                  rotateEnabled={selectionCount === 1}
                  rotationSnaps={ROTATION_SNAPS}
                  rotationSnapTolerance={4}
                  ignoreStroke
                  onTransformStart={() => record()}
                  boundBoxFunc={transformBound}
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
          {selectionCount > 0 && (
            <div className="template-align-panel" data-testid="template-align-panel" style={{ marginBottom: 'var(--spacing-md)' }}>
              <div className="section-title">
                Ausrichten {selectionCount === 1 ? '(an der Seite)' : `(${selectionCount} Plätze)`}
              </div>
              <div className="template-align-grid">
                {ALIGN_BUTTONS.map((b) => (
                  <button
                    key={b.value}
                    className="btn btn-secondary btn-icon"
                    data-testid={`align-${b.value}`}
                    title={b.title}
                    onClick={() => align(b.value)}
                  >
                    {b.icon}
                  </button>
                ))}
              </div>
              {selectionCount >= 2 && (
                <>
                  <div className="section-title" style={{ marginTop: 'var(--spacing-sm)' }}>Verteilen</div>
                  <div className="template-align-grid">
                    <button
                      className="btn btn-secondary"
                      data-testid="distribute-horizontal"
                      disabled={selectionCount < 3}
                      title="Gleiche Abstände nebeneinander (ab 3 Plätzen)"
                      onClick={() => updateSelected((slots, ids) => distributeSlots(slots, ids, 'horizontal'))}
                    >
                      ↔ waagerecht
                    </button>
                    <button
                      className="btn btn-secondary"
                      data-testid="distribute-vertical"
                      disabled={selectionCount < 3}
                      title="Gleiche Abstände untereinander (ab 3 Plätzen)"
                      onClick={() => updateSelected((slots, ids) => distributeSlots(slots, ids, 'vertical'))}
                    >
                      ↕ senkrecht
                    </button>
                  </div>
                  <div className="section-title" style={{ marginTop: 'var(--spacing-sm)' }}>Gleiche Größe</div>
                  <div className="template-align-grid">
                    <button className="btn btn-secondary" data-testid="match-width" title="Breite des zuerst gewählten Platzes" onClick={() => matchSize('width')}>
                      Breite
                    </button>
                    <button className="btn btn-secondary" data-testid="match-height" title="Höhe des zuerst gewählten Platzes" onClick={() => matchSize('height')}>
                      Höhe
                    </button>
                    <button className="btn btn-secondary" data-testid="match-both" title="Breite und Höhe des zuerst gewählten Platzes" onClick={() => matchSize('both')}>
                      Beides
                    </button>
                  </div>
                  <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', margin: 'var(--spacing-xs) 0 0' }}>
                    Bezug für die Größe ist der zuerst gewählte Platz.
                  </p>
                </>
              )}
            </div>
          )}
          {selectedSlot ? (
            <>
              <div className="section-title">Slot-Eigenschaften</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-sm)', fontSize: '0.875rem' }}>
                <label>
                  Typ
                  <select
                    value={selectedSlot.type}
                    onChange={(e) => updateSlot(selectedSlot.id, { type: e.target.value as SlotType }, 'type')}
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
                      onChange={(e) => updateSlot(selectedSlot.id, { [key]: Number(e.target.value) }, key)}
                      style={{ display: 'block', width: '100%', marginTop: '2px', padding: '4px', borderRadius: '4px', border: '1px solid var(--color-border)' }}
                    />
                  </label>
                ))}
                <label>
                  Drehung (°)
                  <input
                    type="number"
                    data-testid="slot-rotation"
                    min={-180}
                    max={180}
                    step={1}
                    value={selectedSlot.rotation ?? 0}
                    onChange={(e) => setRotation(selectedSlot.id, Number(e.target.value))}
                    style={{ display: 'block', width: '100%', marginTop: '2px', padding: '4px', borderRadius: '4px', border: '1px solid var(--color-border)' }}
                  />
                </label>
                <div className="template-rotation-buttons">
                  {QUICK_ROTATIONS.map((r) => (
                    <button
                      key={r}
                      className="btn btn-secondary"
                      title={r === 0 ? 'Gerade stellen' : `Auf ${r}° stellen`}
                      onClick={() => setRotation(selectedSlot.id, r)}
                    >
                      {r > 0 ? `+${r}` : r}°
                    </button>
                  ))}
                </div>
                {selectedSlot.type === 'text' && (
                  <div data-testid="slot-text-style">
                    Textstil (Voreinstellung)
                    <div className="text-toolbar template-text-style">
                      <TextStyleControls
                        style={selectedSlot.textStyle ?? {}}
                        fonts={project?.fonts}
                        onChange={(patch) => setTextStyle(selectedSlot.id, patch)}
                      />
                    </div>
                    <button
                      className="btn btn-secondary"
                      style={{ marginTop: '4px', width: '100%' }}
                      disabled={!selectedSlot.textStyle}
                      onClick={() => setTextStyle(selectedSlot.id, null)}
                    >
                      Textstil zurücksetzen
                    </button>
                    <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', margin: '4px 0 0' }}>
                      Gilt auf Seiten mit dieser Vorlage für jeden Text ohne eigenen Stil; dort lässt er sich pro Text ändern.
                    </p>
                  </div>
                )}
                {selectedSlot.type === 'image' && (
                  <label>
                    Bild-Fit
                    <select
                      value={selectedSlot.imageFit ?? 'cover'}
                      onChange={(e) => updateSlot(selectedSlot.id, { imageFit: e.target.value as ImageFit }, 'fit')}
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
          ) : selectionCount === 0 ? (
            <div style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem', textAlign: 'center', marginTop: 'var(--spacing-xl)' }}>
              Slot auswählen um Eigenschaften zu bearbeiten
            </div>
          ) : null}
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
