import { useEffect, useRef, useState } from 'react';
import {
  BACK_COVER_PAGE_INDEX,
  BUNDLED_FONTS,
  suggestBackCoverTexts,
  type TextStyle,
  type VerticalAlign,
} from '@memoryink/core';
import { useAppStore } from '../store';

interface TextToolbarProps {
  pageIndex: number;
  slotId: string;
  currentStyle: Partial<TextStyle>;
  templateStyle?: TextStyle;
}

/** Font sizes in pt (print size) */
const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 60, 72];

/** Line heights (multiple of the font size) — same default as the PDF renderer */
export const LINE_HEIGHTS = [1, 1.15, 1.2, 1.3, 1.4, 1.5, 1.75, 2];
export const DEFAULT_LINE_HEIGHT = 1.4;

const VERTICAL_ALIGNS: { value: VerticalAlign; title: string; path: string }[] = [
  { value: 'top', title: 'Oben ausrichten', path: 'M1 1.5h12M4 4h6M4 6.5h6' },
  { value: 'middle', title: 'Vertikal zentrieren', path: 'M4 4.5h6M4 7h6M4 9.5h6M1 1.5h12M1 12.5h12' },
  { value: 'bottom', title: 'Unten ausrichten', path: 'M1 12.5h12M4 10h6M4 7.5h6' },
];

const formatLineHeight = (v: number) => v.toLocaleString('de-DE', { maximumFractionDigits: 2 });

export function TextToolbar({ pageIndex, slotId, currentStyle, templateStyle }: TextToolbarProps) {
  const { project, setSlotTextStyle } = useAppStore();
  return (
    <div className="text-toolbar" onClick={(e) => e.stopPropagation()}>
      <TextStyleControls
        style={currentStyle}
        fallback={templateStyle}
        fonts={project?.fonts}
        onChange={(style) => setSlotTextStyle(pageIndex, slotId, style)}
      />
      {pageIndex === BACK_COVER_PAGE_INDEX && <SuggestTextButton pageIndex={pageIndex} slotId={slotId} />}
    </div>
  );
}

/** „Text vorschlagen“: back cover texts from project name, photo period (EXIF) and book size */
function SuggestTextButton({ pageIndex, slotId }: { pageIndex: number; slotId: string }) {
  const project = useAppStore((s) => s.project);
  const setSlotText = useAppStore((s) => s.setSlotText);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  if (!project) return null;
  const suggestions = open ? suggestBackCoverTexts(project) : [];

  return (
    <span className="text-suggest" ref={ref}>
      <span className="text-toolbar-separator" />
      <button
        type="button"
        className={`text-toolbar-btn text-suggest-toggle${open ? ' active' : ''}`}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-haspopup="menu"
        data-testid="suggest-text"
        title="Klappentext aus Projektname, Aufnahmezeitraum und Umfang vorschlagen"
      >
        Text vorschlagen
      </button>
      {open && (
        <div className="text-suggest-menu" role="menu" data-testid="suggest-text-menu">
          {suggestions.length === 0 ? (
            <p className="text-suggest-empty">
              Noch nichts vorzuschlagen: Gib dem Projekt einen Namen oder füge Fotos mit Aufnahmedatum hinzu.
            </p>
          ) : (
            suggestions.map((s) => (
              <button
                key={s.label}
                type="button"
                role="menuitem"
                className="text-suggest-item"
                onClick={() => {
                  setSlotText(pageIndex, slotId, s.text);
                  setOpen(false);
                }}
              >
                <span className="text-suggest-label">{s.label}</span>
                <span className="text-suggest-text">{s.text}</span>
              </button>
            ))
          )}
          <p className="text-suggest-hint">Ersetzt den Text dieses Felds — rückgängig mit Strg+Z.</p>
        </div>
      )}
    </span>
  );
}

interface TextStyleControlsProps {
  /** Values set here */
  style: Partial<TextStyle>;
  /** Shown where `style` has no value (e.g. the template's preset) */
  fallback?: Partial<TextStyle>;
  /** Fonts listed first (the project's fonts); all bundled fonts follow */
  fonts?: readonly string[];
  /** A change of one or more values (`undefined` resets a value to the fallback) */
  onChange: (style: Partial<TextStyle>) => void;
}

/** Font, size, colour, weight, style, alignment and line height — page and template editor */
export function TextStyleControls({ style: currentStyle, fallback: templateStyle, fonts: preferred, onChange: update }: TextStyleControlsProps) {
  // Template fonts first, then all other bundled fonts
  const fonts = [...new Set([...(preferred ?? []), ...BUNDLED_FONTS.map((f) => f.family)])];

  const fontFamily = currentStyle.fontFamily ?? templateStyle?.fontFamily ?? '';
  const fontSize = currentStyle.fontSize ?? templateStyle?.fontSize ?? 12;
  const fontWeight = currentStyle.fontWeight ?? templateStyle?.fontWeight ?? 'normal';
  const fontStyleVal = currentStyle.fontStyle ?? templateStyle?.fontStyle ?? 'normal';
  const color = currentStyle.color ?? templateStyle?.color ?? '#1e293b';
  const align = currentStyle.align ?? templateStyle?.align ?? 'center';
  const verticalAlign = currentStyle.verticalAlign ?? templateStyle?.verticalAlign ?? 'middle';
  const lineHeight = currentStyle.lineHeight ?? templateStyle?.lineHeight ?? DEFAULT_LINE_HEIGHT;

  return (
    <>
      {fonts.length > 0 && (
        <select
          className="text-toolbar-select"
          value={fontFamily}
          onChange={(e) => update({ fontFamily: e.target.value || undefined })}
          title="Schriftart"
        >
          <option value="">Standard</option>
          {fonts.map((f) => (
            <option key={f} value={f} style={{ fontFamily: `'${f}'` }}>{f}</option>
          ))}
        </select>
      )}

      <select
        className="text-toolbar-select"
        value={fontSize}
        onChange={(e) => update({ fontSize: Number(e.target.value) })}
        title="Schriftgröße"
      >
        {[...new Set([...FONT_SIZES, fontSize])].sort((a, b) => a - b).map((s) => (
          <option key={s} value={s}>{s} pt</option>
        ))}
      </select>

      <input
        type="color"
        className="text-toolbar-color"
        value={color}
        onChange={(e) => update({ color: e.target.value })}
        title="Textfarbe"
      />

      <button
        className={`text-toolbar-btn${fontWeight === 'bold' ? ' active' : ''}`}
        onClick={() => update({ fontWeight: fontWeight === 'bold' ? 'normal' : 'bold' })}
        title="Fett"
      >
        B
      </button>

      <button
        className={`text-toolbar-btn italic${fontStyleVal === 'italic' ? ' active' : ''}`}
        onClick={() => update({ fontStyle: fontStyleVal === 'italic' ? 'normal' : 'italic' })}
        title="Kursiv"
      >
        I
      </button>

      <span className="text-toolbar-separator" />

      <button
        className={`text-toolbar-btn${align === 'left' ? ' active' : ''}`}
        onClick={() => update({ align: 'left' })}
        title="Linksbündig"
      >
        <svg width="14" height="14" viewBox="0 0 14 14"><path d="M1 2h12M1 5h8M1 8h12M1 11h8" stroke="currentColor" strokeWidth="1.5" fill="none"/></svg>
      </button>
      <button
        className={`text-toolbar-btn${align === 'center' ? ' active' : ''}`}
        onClick={() => update({ align: 'center' })}
        title="Zentriert"
      >
        <svg width="14" height="14" viewBox="0 0 14 14"><path d="M1 2h12M3 5h8M1 8h12M3 11h8" stroke="currentColor" strokeWidth="1.5" fill="none"/></svg>
      </button>
      <button
        className={`text-toolbar-btn${align === 'right' ? ' active' : ''}`}
        onClick={() => update({ align: 'right' })}
        title="Rechtsbündig"
      >
        <svg width="14" height="14" viewBox="0 0 14 14"><path d="M1 2h12M5 5h8M1 8h12M5 11h8" stroke="currentColor" strokeWidth="1.5" fill="none"/></svg>
      </button>

      <span className="text-toolbar-separator" />

      {VERTICAL_ALIGNS.map((v) => (
        <button
          key={v.value}
          className={`text-toolbar-btn${verticalAlign === v.value ? ' active' : ''}`}
          onClick={() => update({ verticalAlign: v.value })}
          title={v.title}
          aria-label={v.title}
          aria-pressed={verticalAlign === v.value}
        >
          <svg width="14" height="14" viewBox="0 0 14 14"><path d={v.path} stroke="currentColor" strokeWidth="1.5" fill="none"/></svg>
        </button>
      ))}

      <label className="text-toolbar-label" title="Zeilenabstand">
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M6 2.5h7M6 7h7M6 11.5h7M2.5 1.5v11M1 3l1.5-1.5L4 3M1 11l1.5 1.5L4 11" stroke="currentColor" strokeWidth="1.2" fill="none"/></svg>
        <select
          className="text-toolbar-select"
          value={lineHeight}
          onChange={(e) => update({ lineHeight: Number(e.target.value) })}
          aria-label="Zeilenabstand"
        >
          {[...new Set([...LINE_HEIGHTS, lineHeight])].sort((a, b) => a - b).map((v) => (
            <option key={v} value={v}>{formatLineHeight(v)}</option>
          ))}
        </select>
      </label>
    </>
  );
}
