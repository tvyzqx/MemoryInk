import { FastifyInstance } from 'fastify';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import * as projectService from '../services/project-service.js';
import { exportToPdf, closeBrowser } from '@memoryink/pdf-exporter';
import type { BookProject, ExportSettings, PageTemplate } from '@memoryink/core';

const EXPORT_DIR = process.env.EXPORT_DIR || './data/exports';
const TEMP_DIR = process.env.TEMP_DIR || './data/tmp';

// TTL for temporary export files (10 minutes)
const TEMP_TTL_MS = 10 * 60 * 1000;

// Ensure directories exist
await fs.mkdir(EXPORT_DIR, { recursive: true });
await fs.mkdir(TEMP_DIR, { recursive: true });

// Load page templates (in production, this would come from a database or config)
const pageTemplates = new Map<string, PageTemplate>();

// TODO: Load templates from files or database
pageTemplates.set('full-bleed', {
  id: 'full-bleed',
  name: 'Vollbild',
  category: 'single',
  slots: [
    { id: 'main', type: 'image', x: 0, y: 0, width: 100, height: 100, imageFit: 'cover' },
  ],
});

// ============================================
// Temp file cleanup
// ============================================

async function cleanupTempDir(dirPath: string): Promise<void> {
  try {
    await fs.rm(dirPath, { recursive: true, force: true });
  } catch { /* ignore */ }
}

function scheduleCleanup(dirPath: string): void {
  setTimeout(() => {
    cleanupTempDir(dirPath).catch(() => {});
  }, TEMP_TTL_MS);
}

export async function exportRoutes(fastify: FastifyInstance) {
  // ============================================
  // Export from server-stored project
  // ============================================
  fastify.post<{
    Params: { id: string };
    Body: Partial<ExportSettings>;
  }>('/projects/:id/export', async (request, reply) => {
    const projectId = request.params.id;
    const settings = request.body;

    const project = projectService.getProject(projectId);
    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    try {
      const projectExportDir = path.join(EXPORT_DIR, projectId);
      await fs.mkdir(projectExportDir, { recursive: true });

      const result = await exportToPdf(project, pageTemplates, projectExportDir, settings);

      return {
        success: true,
        ...result,
        downloadUrls: {
          cover: result.coverPath ? `/exports/${projectId}/${path.basename(result.coverPath)}` : null,
          content: result.contentPath ? `/exports/${projectId}/${path.basename(result.contentPath)}` : null,
        },
      };
    } catch (error) {
      fastify.log.error(error);
      return reply.status(500).send({
        error: 'Export failed',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // ============================================
  // Temporary export (local-first flow)
  // Client sends project JSON + image blobs,
  // server generates PDF, client downloads,
  // server cleans up after TTL.
  // ============================================
  fastify.post('/export', async (request, reply) => {
    const sessionId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const sessionDir = path.join(TEMP_DIR, sessionId);
    const imageDir = path.join(sessionDir, 'images');
    const outputDir = path.join(sessionDir, 'output');

    await fs.mkdir(imageDir, { recursive: true });
    await fs.mkdir(outputDir, { recursive: true });

    // Schedule cleanup regardless of outcome
    scheduleCleanup(sessionDir);

    try {
      let project: BookProject | null = null;
      let settings: Partial<ExportSettings> = {};
      const imagePathMap = new Map<string, string>(); // imageId -> local file path

      const parts = request.parts();

      for await (const part of parts) {
        if (part.type === 'file') {
          if (part.fieldname === 'project') {
            // Parse project JSON
            const chunks: Buffer[] = [];
            for await (const chunk of part.file) {
              chunks.push(chunk);
            }
            project = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
          } else if (part.fieldname === 'settings') {
            // Parse settings JSON
            const chunks: Buffer[] = [];
            for await (const chunk of part.file) {
              chunks.push(chunk);
            }
            settings = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
          } else if (part.fieldname === 'images') {
            // Save image to temp directory
            // Filename format: imageId__originalFilename.ext
            const filename = part.filename ?? 'unknown.jpg';
            const imageId = filename.split('__', 2)[0]!;
            const ext = path.extname(filename) || '.jpg';
            const localPath = path.join(imageDir, `${imageId}${ext}`);
            await pipeline(part.file, createWriteStream(localPath));
            imagePathMap.set(imageId, localPath);
          }
        }
      }

      if (!project) {
        return reply.status(400).send({ error: 'Missing project data' });
      }

      // Rewrite image paths to point to temp files
      project.images = project.images.map((img) => {
        const localPath = imagePathMap.get(img.id);
        if (localPath) {
          return {
            ...img,
            metadata: { ...img.metadata, path: localPath },
          };
        }
        return img;
      });

      // Generate PDF
      const result = await exportToPdf(project, pageTemplates, outputDir, settings);

      return {
        success: true,
        ...result,
        downloadUrls: {
          cover: result.coverPath ? `/tmp-exports/${sessionId}/${path.basename(result.coverPath)}` : null,
          content: result.contentPath ? `/tmp-exports/${sessionId}/${path.basename(result.contentPath)}` : null,
        },
      };
    } catch (error) {
      fastify.log.error(error);
      // Cleanup immediately on error
      cleanupTempDir(sessionDir).catch(() => {});
      return reply.status(500).send({
        error: 'Export failed',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // ============================================
  // Download endpoints
  // ============================================

  // Server-stored exports
  fastify.get<{ Params: { id: string; filename: string } }>(
    '/exports/:id/:filename',
    async (request, reply) => {
      const filePath = path.join(EXPORT_DIR, request.params.id, request.params.filename);
      try {
        await fs.access(filePath);
        return reply.sendFile(request.params.filename, path.join(EXPORT_DIR, request.params.id));
      } catch {
        return reply.status(404).send({ error: 'File not found' });
      }
    },
  );

  // Temporary exports (auto-cleaned after TTL)
  fastify.get<{ Params: { sessionId: string; filename: string } }>(
    '/tmp-exports/:sessionId/:filename',
    async (request, reply) => {
      const outputDir = path.join(TEMP_DIR, request.params.sessionId, 'output');
      const filePath = path.join(outputDir, request.params.filename);
      try {
        await fs.access(filePath);
        return reply.sendFile(request.params.filename, outputDir);
      } catch {
        return reply.status(404).send({ error: 'File not found or expired' });
      }
    },
  );
}

// Cleanup on shutdown
process.on('SIGTERM', async () => {
  await closeBrowser();
});

process.on('SIGINT', async () => {
  await closeBrowser();
});
