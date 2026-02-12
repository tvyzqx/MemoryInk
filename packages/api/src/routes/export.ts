import { FastifyInstance } from 'fastify';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as projectService from '../services/project-service.js';
import { exportToPdf, closeBrowser } from '@memoryink/pdf-exporter';
import type { ExportSettings, PageTemplate } from '@memoryink/core';

const EXPORT_DIR = process.env.EXPORT_DIR || './data/exports';

// Ensure directory exists
await fs.mkdir(EXPORT_DIR, { recursive: true });

// Load page templates (in production, this would come from a database or config)
const pageTemplates = new Map<string, PageTemplate>();

// TODO: Load templates from files or database
// For now, we'll add a basic template
pageTemplates.set('full-bleed', {
  id: 'full-bleed',
  name: 'Vollbild',
  category: 'single',
  slots: [
    { id: 'main', type: 'image', x: 0, y: 0, width: 100, height: 100, imageFit: 'cover' },
  ],
});

export async function exportRoutes(fastify: FastifyInstance) {
  // Export project to PDF
  fastify.post<{
    Params: { id: string };
    Body: Partial<ExportSettings>;
  }>('/projects/:id/export', async (request, reply) => {
    const projectId = request.params.id;
    const settings = request.body;

    // Get project
    const project = projectService.getProject(projectId);
    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    try {
      // Create export directory for this project
      const projectExportDir = path.join(EXPORT_DIR, projectId);
      await fs.mkdir(projectExportDir, { recursive: true });

      // Export PDF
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

  // Get export status / download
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
    }
  );
}

// Cleanup on shutdown
process.on('SIGTERM', async () => {
  await closeBrowser();
});

process.on('SIGINT', async () => {
  await closeBrowser();
});
