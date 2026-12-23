import { useCallback, useState } from 'react';
import { useDropzone, type FileRejection } from 'react-dropzone';
import { useAppStore } from '../store';
import { ImmichImport } from './ImmichImport';
import { GooglePhotosImport } from './GooglePhotosImport';
import { AccountPanel } from './AccountPanel';
import { SavedProjects } from './SavedProjects';
import { DropboxImport } from './DropboxImport';
import { ICloudImport } from './ICloudImport';
import { DEFAULT_PROJECT_NAME } from '@memoryink/core';
import { VirtualImageGrid } from './VirtualImageGrid';

type ImportTab = 'files' | 'immich' | 'google' | 'dropbox' | 'icloud';

export function ImportStep() {
  const { project, addImagesWithFiles, setImportError, setStep, bookTemplates, createProject, removeImages } = useAppStore();
  const [projectName, setProjectName] = useState(DEFAULT_PROJECT_NAME);
  const [activeTab, setActiveTab] = useState<ImportTab>('files');
  const goToTemplates = useCallback(() => setStep('template'), [setStep]);

  const onDrop = useCallback(
    async (acceptedFiles: File[], rejected: FileRejection[]) => {
      const skipped = rejected.length
        ? `Keine unterstützten Bilder: ${rejected.map((r) => r.file.name).slice(0, 3).join(', ')}${rejected.length > 3 ? ' …' : ''}`
        : null;
      setImportError(skipped);
      if (acceptedFiles.length === 0) return;

      // Create project if not exists
      if (!project && bookTemplates.length > 0) {
        const firstTemplate = bookTemplates[0];
        if (firstTemplate) {
          createProject(projectName, firstTemplate);
        }
      }

      // Store the originals in IndexedDB so the book survives a reload and the
      // export can upload the full-resolution files
      try {
        await addImagesWithFiles(acceptedFiles);
      } catch (err) {
        // creating the project already led to the next step: the message is shown there (NoticeBar)
        setImportError([err instanceof Error ? err.message : String(err), skipped].filter(Boolean).join(' '));
      }
    },
    [project, projectName, bookTemplates, createProject, addImagesWithFiles, setImportError]
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: {
      'image/*': ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif'],
    },
  });

  return (
    <div className="step-page step-page-centered">
      {!project && <ContinueCard />}
      <div className="card" style={{ maxWidth: '600px', width: '100%' }}>
        <h2 style={{ marginBottom: 'var(--spacing-md)' }}>{project ? `Bilder für „${project.name}“` : 'Neues Fotobuch erstellen'}</h2>

        {!project && (
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <label
            style={{
              display: 'block',
              marginBottom: 'var(--spacing-xs)',
              fontWeight: 500,
            }}
          >
            Projektname
          </label>
          <input
            type="text"
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            style={{
              width: '100%',
              padding: 'var(--spacing-sm) var(--spacing-md)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--color-border)',
              fontSize: '1rem',
            }}
          />
        </div>
        )}

        {/* Import tabs */}
        <div className="import-tabs">
          <button
            className={`import-tab${activeTab === 'files' ? ' active' : ''}`}
            onClick={() => setActiveTab('files')}
          >
            Dateien
          </button>
          <button
            className={`import-tab${activeTab === 'immich' ? ' active' : ''}`}
            onClick={() => setActiveTab('immich')}
          >
            immich
          </button>
          <button
            className={`import-tab${activeTab === 'google' ? ' active' : ''}`}
            onClick={() => setActiveTab('google')}
          >
            Google Photos
          </button>
          <button
            className={`import-tab${activeTab === 'dropbox' ? ' active' : ''}`}
            onClick={() => setActiveTab('dropbox')}
          >
            Dropbox
          </button>
          <button
            className={`import-tab${activeTab === 'icloud' ? ' active' : ''}`}
            onClick={() => setActiveTab('icloud')}
          >
            WebDAV / iCloud
          </button>
        </div>

        {/* File upload tab */}
        {activeTab === 'files' && (
          <div
            {...getRootProps()}
            className={`dropzone ${isDragActive ? 'active' : ''}`}
          >
            <input {...getInputProps()} />
            <div style={{ fontSize: '3rem', marginBottom: 'var(--spacing-md)' }}>
              📷
            </div>
            <div className="dropzone-text">
              {isDragActive ? (
                <p>Bilder hier ablegen...</p>
              ) : (
                <>
                  <p style={{ fontWeight: 500, marginBottom: 'var(--spacing-xs)' }}>
                    Bilder hierher ziehen
                  </p>
                  <p style={{ fontSize: '0.875rem' }}>
                    oder klicken zum Auswählen
                  </p>
                </>
              )}
            </div>
          </div>
        )}

        {/* immich tab */}
        {activeTab === 'immich' && (
          <ImmichImport projectName={projectName} onImported={goToTemplates} />
        )}

        {/* Google Photos tab */}
        {activeTab === 'google' && (
          <GooglePhotosImport projectName={projectName} onImported={goToTemplates} />
        )}

        {/* Dropbox tab */}
        {activeTab === 'dropbox' && (
          <DropboxImport projectName={projectName} onImported={goToTemplates} />
        )}

        {/* WebDAV / iCloud tab */}
        {activeTab === 'icloud' && (
          <ICloudImport projectName={projectName} onImported={goToTemplates} />
        )}

        {project && project.images.length > 0 && (
          <div style={{ marginTop: 'var(--spacing-lg)' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 'var(--spacing-sm)',
              }}
            >
              <span>{project.images.length} Bilder importiert</span>
              <button
                className="btn btn-primary"
                onClick={() => setStep('template')}
              >
                Weiter →
              </button>
            </div>

            <VirtualImageGrid
              images={project.images}
              maxVisible={30}
              onRemove={(id) => {
                const img = project.images.find((i) => i.id === id);
                // placed photos also leave their pages
                if (img?.used && !window.confirm('Das Foto ist im Buch platziert. Aus dem Projekt und von den Seiten entfernen?')) return;
                removeImages([id]);
              }}
            />
          </div>
        )}
      </div>
      <SavedProjects />
      <AccountPanel />
    </div>
  );
}


/** Start screen: continue the book edited last (after a click on the title) */
function ContinueCard() {
  const savedProjects = useAppStore((s) => s.savedProjects);
  const openProject = useAppStore((s) => s.openProject);
  const last = [...savedProjects].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
  if (!last) return null;
  return (
    <div className="card" style={{ maxWidth: '600px', width: '100%' }} data-testid="continue-project">
      <h2 style={{ marginBottom: 'var(--spacing-sm)' }}>Weiterbearbeiten</h2>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)' }}>
        <span style={{ flex: 1, minWidth: 0, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{last.name}</span>
        <button className="btn btn-primary" data-testid="continue-project-open" onClick={() => void openProject(last.id)}>
          Fortsetzen
        </button>
      </div>
      <p style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', margin: 'var(--spacing-xs) 0 0' }}>
        Oder unten ein neues Fotobuch beginnen.
      </p>
    </div>
  );
}
