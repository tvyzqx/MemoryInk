import { useCallback, useState } from 'react';
import { useDropzone } from 'react-dropzone';
import { useAppStore } from '../store';
import { ImmichImport } from './ImmichImport';
import { GooglePhotosImport } from './GooglePhotosImport';
import { DropboxImport } from './DropboxImport';
import { ICloudImport } from './ICloudImport';
import type { ProjectImage, ImageMetadata } from '@memoryink/core';
import { generateId } from '@memoryink/core';

type ImportTab = 'files' | 'immich' | 'google' | 'dropbox' | 'icloud';

export function ImportStep() {
  const { project, addImages, setStep, bookTemplates, createProject } = useAppStore();
  const [projectName, setProjectName] = useState('Mein Fotobuch');
  const [activeTab, setActiveTab] = useState<ImportTab>('files');

  const onDrop = useCallback(
    async (acceptedFiles: File[]) => {
      // Create project if not exists
      if (!project && bookTemplates.length > 0) {
        const firstTemplate = bookTemplates[0];
        if (firstTemplate) {
          createProject(projectName, firstTemplate);
        }
      }

      // Process images
      const images: ProjectImage[] = await Promise.all(
        acceptedFiles.map(async (file) => {
          // Create object URL for preview
          const url = URL.createObjectURL(file);

          // Get image dimensions
          const dimensions = await getImageDimensions(url);

          const metadata: ImageMetadata = {
            filename: file.name,
            path: url,
            width: dimensions.width,
            height: dimensions.height,
            fileSize: file.size,
            mimeType: file.type,
            exif: {
              // In real implementation, would extract EXIF from file
              dateTaken: new Date(file.lastModified),
            },
          };

          return {
            id: generateId(),
            metadata,
            used: false,
          };
        })
      );

      addImages(images);
    },
    [project, projectName, bookTemplates, createProject, addImages]
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: {
      'image/*': ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif'],
    },
  });

  return (
    <div
      style={{
        gridColumn: '1 / -1',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 'var(--spacing-xl)',
        gap: 'var(--spacing-lg)',
      }}
    >
      <div className="card" style={{ maxWidth: '600px', width: '100%' }}>
        <h2 style={{ marginBottom: 'var(--spacing-md)' }}>Neues Fotobuch erstellen</h2>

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
          <ImmichImport onImported={() => setStep('template')} />
        )}

        {/* Google Photos tab */}
        {activeTab === 'google' && (
          <GooglePhotosImport onImported={() => setStep('template')} />
        )}

        {/* Dropbox tab */}
        {activeTab === 'dropbox' && (
          <DropboxImport onImported={() => setStep('template')} />
        )}

        {/* WebDAV / iCloud tab */}
        {activeTab === 'icloud' && (
          <ICloudImport onImported={() => setStep('template')} />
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

            <div className="image-grid">
              {project.images.slice(0, 9).map((img) => (
                <div
                  key={img.id}
                  className="image-thumbnail"
                  style={{
                    background: `url(${img.metadata.path}) center/cover`,
                  }}
                />
              ))}
            </div>

            {project.images.length > 9 && (
              <div
                style={{
                  textAlign: 'center',
                  padding: 'var(--spacing-sm)',
                  color: 'var(--color-text-muted)',
                }}
              >
                +{project.images.length - 9} weitere Bilder
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

async function getImageDimensions(
  url: string
): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      resolve({ width: 0, height: 0 });
    };
    img.src = url;
  });
}
