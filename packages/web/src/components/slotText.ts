import type { CSSProperties } from 'react';
import { DEFAULT_FONT_FAMILY, MM_PER_PT, type SlotDefinition, type TextSlotContent } from '@memoryink/core';

/** Text style of a slot: content overrides, then template defaults — same defaults as the PDF */
export function resolveTextStyle(slot: SlotDefinition, content: TextSlotContent | null | undefined) {
  return {
    fontFamily: content?.style?.fontFamily ?? slot.textStyle?.fontFamily,
    fontSize: content?.style?.fontSize ?? slot.textStyle?.fontSize ?? 12,
    fontWeight: content?.style?.fontWeight ?? slot.textStyle?.fontWeight,
    fontStyle: content?.style?.fontStyle ?? slot.textStyle?.fontStyle,
    color: content?.style?.color ?? slot.textStyle?.color,
    align: content?.style?.align ?? slot.textStyle?.align ?? 'center',
    verticalAlign: content?.style?.verticalAlign ?? slot.textStyle?.verticalAlign ?? 'middle',
    lineHeight: content?.style?.lineHeight ?? slot.textStyle?.lineHeight ?? 1.4,
  };
}

export type ResolvedTextStyle = ReturnType<typeof resolveTextStyle>;

const quote = (f: string) => (/^(serif|sans-serif|monospace|cursive)$/.test(f) ? f : `'${f}'`);

/**
 * CSS of a slot text true to print scale. The page element is a size container, so 100cqw is
 * the page width and the font size (pt) maps exactly to the PDF.
 */
export function printTextCss(style: ResolvedTextStyle, pageWidthMm: number): CSSProperties {
  return {
    display: 'flex',
    alignItems: style.verticalAlign === 'top' ? 'flex-start' : style.verticalAlign === 'bottom' ? 'flex-end' : 'center',
    justifyContent: style.align === 'left' ? 'flex-start' : style.align === 'right' ? 'flex-end' : 'center',
    width: '100%',
    height: '100%',
    color: style.color ?? '#000000',
    fontFamily: `${quote(style.fontFamily || DEFAULT_FONT_FAMILY)}, sans-serif`,
    fontSize: `calc(${style.fontSize} * ${MM_PER_PT} / ${pageWidthMm} * 100cqw)`,
    fontWeight: style.fontWeight,
    fontStyle: style.fontStyle,
    lineHeight: style.lineHeight,
    textAlign: style.align as CSSProperties['textAlign'],
    padding: 0,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    overflowWrap: 'break-word',
  };
}
