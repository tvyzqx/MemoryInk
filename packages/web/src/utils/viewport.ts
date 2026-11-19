// ============================================
// Visible height of the page (on-screen keyboard)
// ============================================
// iOS Safari does not shrink the layout when the keyboard opens — only the visual viewport.
// The app height follows the visual viewport (CSS variable --app-height), so a focused field
// (text slot, login token) is never hidden behind the keyboard.

/** Height for the CSS variable: the visual viewport, rounded to whole pixels */
export function appHeightValue(visualHeight: number | undefined, innerHeight: number): string {
  const h = visualHeight && visualHeight > 0 ? visualHeight : innerHeight;
  return `${Math.round(h)}px`;
}

/** Keep --app-height on <html> in sync with the visible height; returns the cleanup */
export function installAppHeightVar(win: Window = window): () => void {
  const vv = win.visualViewport;
  const update = () => {
    win.document.documentElement.style.setProperty('--app-height', appHeightValue(vv?.height, win.innerHeight));
  };
  update();
  vv?.addEventListener('resize', update);
  win.addEventListener('resize', update);
  return () => {
    vv?.removeEventListener('resize', update);
    win.removeEventListener('resize', update);
  };
}
