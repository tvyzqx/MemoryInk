// ============================================
// Text layout for the PDFKit renderer
// ============================================
//
// Pure, no Node APIs — runs on the server and in the browser. Mirrors the CSS the editor
// uses for text slots (see html.ts textCss):
//   white-space: pre-wrap      → line feeds break, spaces are kept; spaces before an automatic
//                                line break hang (do not count for the alignment), spaces at the
//                                end of a paragraph count as far as they fit (as in Blink/WebKit)
//   overflow-wrap: break-word  → a word longer than the line is broken between characters
//   text-align, line-height, flex centring (vertical-align)
// Break opportunities: after spaces, and after a hyphen, dash or slash that follows a letter
// and is not followed by a digit (roughly what the Unicode line breaking algorithm allows there).

/** Measures text in one face (width in the unit of the caller, e.g. pt at the font size) */
export interface TextMeasurer {
  /** Face for a code point; null if no face of the font has it */
  faceFor(codePoint: number): string | null;
  /** Width of `text`, all of which uses `face` */
  width(text: string, face: string): number;
}

export interface TextRun {
  text: string;
  face: string;
  width: number;
}

export interface TextLine {
  runs: TextRun[];
  /** Width used for the alignment: without hanging spaces */
  width: number;
}

export interface TextLayout {
  lines: TextLine[];
  /** Characters no face has (drawn with the fallback face, reported by the export) */
  missing: string[];
  /** A single character is wider than the box (horizontal overflow) */
  tooWide: boolean;
}

interface Token {
  text: string;
  space: boolean;
}

const BREAK_AFTER = /[-‐–—/]/u;
const LETTER = /\p{L}/u;
const DIGIT = /\p{Nd}/u;
const EPSILON = 0.01;

/** Split a paragraph into words and runs of spaces; words also end after a breakable hyphen/dash/slash */
export function tokenize(paragraph: string): Token[] {
  const tokens: Token[] = [];
  for (const m of paragraph.matchAll(/[ \t]+|[^ \t]+/g)) {
    const text = m[0].replace(/\t/g, ' ');
    if (text.startsWith(' ')) {
      tokens.push({ text, space: true });
      continue;
    }
    const chars = Array.from(text);
    let start = 0;
    for (let i = 0; i < chars.length - 1; i++) {
      if (BREAK_AFTER.test(chars[i]!) && i > 0 && LETTER.test(chars[i - 1]!) && !DIGIT.test(chars[i + 1]!)) {
        tokens.push({ text: chars.slice(start, i + 1).join(''), space: false });
        start = i + 1;
      }
    }
    tokens.push({ text: chars.slice(start).join(''), space: false });
  }
  return tokens;
}

/**
 * Lay out `text` into lines of at most `maxWidth`. Returns the lines with their runs (text in
 * one face each); positions are left to the caller (alignment, line height, baseline).
 */
export function layoutText(text: string, maxWidth: number, measurer: TextMeasurer): TextLayout {
  const missing = new Set<string>();
  let tooWide = false;
  let fallbackFace: string | null = null;

  const faceOf = (ch: string): string => {
    const face = measurer.faceFor(ch.codePointAt(0)!);
    if (face) {
      fallbackFace ??= face;
      return face;
    }
    if (!/\s/u.test(ch)) missing.add(ch);
    return fallbackFace ?? measurer.faceFor(0x20) ?? measurer.faceFor(0x41) ?? '';
  };

  /** Runs of a piece of text (consecutive characters of the same face) */
  const runsOf = (piece: string): TextRun[] => {
    const runs: TextRun[] = [];
    for (const ch of piece) {
      const face = faceOf(ch);
      const last = runs[runs.length - 1];
      if (last && last.face === face) last.text += ch;
      else runs.push({ text: ch, face, width: 0 });
    }
    for (const run of runs) run.width = measurer.width(run.text, run.face);
    return runs;
  };
  const widthOf = (runs: TextRun[]) => runs.reduce((sum, r) => sum + r.width, 0);

  const lines: TextLine[] = [];
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    let runs: TextRun[] = [];
    /** Width including trailing spaces */
    let full = 0;
    /** Width up to the end of the last word */
    let content = 0;
    let hasWord = false;

    /** `end`: last line of the paragraph — its trailing spaces count as far as they fit */
    const pushLine = (end = false) => {
      lines.push({ runs: mergeRuns(runs), width: end ? Math.max(content, Math.min(full, maxWidth)) : content });
      runs = [];
      full = 0;
      content = 0;
      hasWord = false;
    };

    for (const token of tokenize(paragraph)) {
      const tokenRuns = runsOf(token.text);
      const w = widthOf(tokenRuns);
      if (token.space) {
        // spaces never break a line; at its end they hang
        runs.push(...tokenRuns);
        full += w;
        continue;
      }
      if ((hasWord || full > 0) && full + w > maxWidth + EPSILON) pushLine();
      if (w <= maxWidth + EPSILON) {
        runs.push(...tokenRuns);
        full += w;
        content = full;
        hasWord = true;
        continue;
      }
      // overflow-wrap: break-word — the word alone is too wide: break between characters
      for (const ch of Array.from(token.text)) {
        const chRuns = runsOf(ch);
        const cw = widthOf(chRuns);
        if (hasWord && full + cw > maxWidth + EPSILON) pushLine();
        if (cw > maxWidth + EPSILON) tooWide = true;
        runs.push(...chRuns);
        full += cw;
        content = full;
        hasWord = true;
      }
    }
    pushLine(true);
  }

  return { lines, missing: [...missing], tooWide };
}

function mergeRuns(runs: TextRun[]): TextRun[] {
  const merged: TextRun[] = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (last && last.face === run.face) {
      last.text += run.text;
      last.width += run.width;
    } else {
      merged.push({ ...run });
    }
  }
  return merged;
}
