import { useEffect, useRef, useState } from 'react';

/**
 * Thumbnails of a photo service as object URLs: loaded on demand with a few parallel
 * requests, kept while the tab is open and released on unmount.
 */
export interface ThumbnailCache {
  get(id: string): string | undefined;
  load(id: string): Promise<string | undefined>;
}

const PARALLEL = 6;

export function useThumbnailCache(fetchUrl: (id: string) => Promise<string>): ThumbnailCache {
  const ref = useRef<{ cache: ThumbnailCache; urls: Map<string, string> } | null>(null);
  if (!ref.current) {
    const urls = new Map<string, string>();
    const pending = new Map<string, Promise<string | undefined>>();
    const queue: Array<() => void> = [];
    let running = 0;
    const next = () => {
      while (running < PARALLEL && queue.length) {
        running++;
        queue.shift()!();
      }
    };
    const cache: ThumbnailCache = {
      get: (id) => urls.get(id),
      load(id) {
        const known = urls.get(id);
        if (known) return Promise.resolve(known);
        let promise = pending.get(id);
        if (!promise) {
          promise = new Promise<string | undefined>((resolve) => {
            queue.push(() => {
              fetchUrl(id)
                .then((url) => {
                  urls.set(id, url);
                  resolve(url);
                })
                .catch(() => resolve(undefined))
                .finally(() => {
                  pending.delete(id);
                  running--;
                  next();
                });
            });
            next();
          });
          pending.set(id, promise);
        }
        return promise;
      },
    };
    ref.current = { cache, urls };
  }
  useEffect(() => {
    const urls = ref.current!.urls;
    return () => {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);
  return ref.current.cache;
}

interface Props {
  id: string;
  title: string;
  cache?: ThumbnailCache;
  /** Direct image URL instead of the cache (e.g. Dropbox thumbnail link) */
  src?: string;
  selected: boolean;
  disabled?: boolean;
  onToggle: () => void;
}

/** Selectable thumbnail; loads its image once it scrolls into view */
export function RemoteThumb({ id, title, cache, src, selected, disabled, onToggle }: Props) {
  const ref = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState<string | undefined>(src ?? cache?.get(id));

  useEffect(() => {
    if (src || !cache || url) return;
    const el = ref.current;
    if (!el) return;
    let alive = true;
    const start = () => {
      cache.load(id).then((u) => {
        if (alive && u) setUrl(u);
      });
    };
    if (typeof IntersectionObserver === 'undefined') {
      start();
      return () => {
        alive = false;
      };
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          observer.disconnect();
          start();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(el);
    return () => {
      alive = false;
      observer.disconnect();
    };
  }, [id, cache, src, url]);

  return (
    <button
      ref={ref}
      type="button"
      className="remote-thumb"
      aria-pressed={selected}
      aria-label={title}
      title={title}
      disabled={disabled}
      onClick={onToggle}
      style={url ? { backgroundImage: `url(${url})` } : undefined}
    >
      {!url && <span className="remote-thumb-name">{title}</span>}
      {selected && (
        <span className="remote-thumb-check" aria-hidden>
          ✓
        </span>
      )}
    </button>
  );
}
