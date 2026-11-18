import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '../store';
import {
  importRemoteImages,
  failedSummary,
  projectNameForImport,
  type RemoteImageSource,
  type RemoteImportProgress,
} from '../api/remote-import';

/**
 * Shared import flow of the photo-service tabs: download the originals into IndexedDB,
 * create the project with the first images if needed (named after the album/folder unless
 * the user typed a name), show progress, report failures and continue to the next step when something arrived.
 */
export function useRemoteImport(projectName: string, onImported: () => void) {
  const [progress, setProgress] = useState<RemoteImportProgress | null>(null);
  const [error, setError] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const run = useCallback(
    async (sources: RemoteImageSource[], collectionName?: string) => {
      if (!sources.length) return;
      if (!useAppStore.getState().project && !useAppStore.getState().bookTemplates[0]) {
        setError('Keine Buch-Vorlage verfügbar.');
        return;
      }
      // The project is created with the first downloaded images, so a cancelled or failed
      // import leaves no empty project behind
      const addFiles = async (files: File[]) => {
        const store = useAppStore.getState();
        if (!store.project) {
          const template = store.bookTemplates[0];
          if (!template) throw new Error('Keine Buch-Vorlage verfügbar.');
          store.createProject(projectNameForImport(projectName, collectionName), template, { stayOnStep: true });
        }
        await useAppStore.getState().addImagesWithFiles(files);
      };
      const controller = new AbortController();
      abortRef.current = controller;
      setError('');
      try {
        const result = await importRemoteImages(
          sources,
          addFiles,
          { signal: controller.signal, onProgress: setProgress },
        );
        if (result.aborted) return;
        if (result.failed.length) setError(failedSummary(result.failed));
        if (result.imported > 0 && result.failed.length === 0) onImported();
      } catch (err) {
        setError('Fehler beim Importieren: ' + (err instanceof Error ? err.message : String(err)));
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        setProgress(null);
      }
    },
    [projectName, onImported],
  );

  const cancel = useCallback(() => abortRef.current?.abort(), []);

  return { run, cancel, progress, importing: progress !== null, error, setError };
}

/** Button label while importing, e.g. „Lade 12 / 80 …“ */
export function progressLabel(progress: RemoteImportProgress | null, idle: string): string {
  if (!progress) return idle;
  return `Lade ${progress.done} / ${progress.total} …`;
}
