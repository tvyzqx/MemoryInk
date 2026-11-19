import { useSyncExternalStore } from 'react';

/**
 * Phone layout: narrow screens and phones held sideways (wide but very low).
 * Must match the `@media` rules of the phone layout in styles/index.css.
 */
export const PHONE_QUERY = '(max-width: 768px), (max-height: 500px) and (orientation: landscape)';

function matches(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
}

/** Live result of a CSS media query (re-renders when it changes, e.g. on rotation) */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
      const mql = window.matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    () => matches(query),
    () => false,
  );
}

/** True in the phone layout (canvas full screen, tools in bottom sheets) */
export function useIsPhone(): boolean {
  return useMediaQuery(PHONE_QUERY);
}
