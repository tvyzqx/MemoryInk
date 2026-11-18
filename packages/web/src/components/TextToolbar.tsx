import { BUNDLED_FONTS, type TextStyle, type TextAlign } from '@memoryink/core';
import { useAppStore } from '../store';

interface TextToolbarProps {
  pageIndex: number;
  slotId: string;
  currentStyle: Partial<TextStyle>;
  templateStyle?: TextStyle;
}

/** Font sizes in pt (print size) */
const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 60, 72];

export function TextToolbar({ pageIndex, slotId, currentStyle, templateStyle }: TextToolbarProps) {
  const { project, setSlotTextStyle } = useAppStore();
  // Template fonts first, then all other bundled fonts
  const fonts = [...new Set([...(project?.fonts ?? []), ...BUNDLED_FONTS.map((f) => f.family)])];

  const fontFamily = currentStyle.fontFamily ?? templateStyle?.fontFamily ?? '';
  const fontSize = currentStyle.fontSize ?? templateStyle?.fontSize ?? 12;
  const fontWeight = currentStyle.fontWeight ?? templateStyle?.fontWeight ?? 'normal';
  const fontStyleVal = currentStyle.fontStyle ?? 'normal';
  const color = currentStyle.color ?? templateStyle?.color ?? '#1e293b';
  const align = currentStyle.align ?? templateStyle?.align ?? 'center';

  const update = (style: Partial<TextStyle>) => {
    setSlotTextStyle(pageIndex, slotId, style);
  };

  return (
    <div className="text-toolbar" onClick={(e) => e.stopPropagation()}>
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
    </div>
  );
}
