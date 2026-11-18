import { FastifyInstance } from 'fastify';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import { nanoid } from 'nanoid';
import * as projectService from '../services/project-service.js';
import { currentUser, uploadRateLimit } from '../plugins/auth.js';

const UPLOAD_DIR = process.env.UPLOAD_DIR || './data/uploads';
const THUMBNAIL_DIR = process.env.THUMBNAIL_DIR || './data/thumbnails';

// Ensure directories exist
await fs.mkdir(UPLOAD_DIR, { recursive: true });
await fs.mkdir(THUMBNAIL_DIR, { recursive: true });

const STORED_NAME = /^[\w-]{1,64}\.[\w]{1,10}$/;

export async function uploadRoutes(fastify: FastifyInstance) {
  // Serve an uploaded image — only to the owner of its project (replaces the former
  // public static /uploads/ directory)
  fastify.get<{ Params: { filename: string } }>('/uploads/:filename', async (request, reply) => {
    const { filename } = request.params;
    if (!STORED_NAME.test(filename)) return reply.status(404).send({ error: 'Not found' });
    const storedPath = path.join(UPLOAD_DIR, filename);
    if (projectService.getUploadOwner(storedPath) !== currentUser(request).id) {
      return reply.status(404).send({ error: 'Not found' });
    }
    return reply.sendFile(filename, path.resolve(UPLOAD_DIR));
  });

  // Upload images to a project (ownership is checked in plugins/auth.ts)
  fastify.post<{ Params: { id: string } }>('/projects/:id/upload', { config: uploadRateLimit(fastify) }, async (request, reply) => {
    const projectId = request.params.id;

    // Check project exists
    const project = projectService.getProject(projectId);
    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    const parts = request.parts();
    const uploadedImages: Awaited<ReturnType<typeof projectService.addImage>>[] = [];

    for await (const part of parts) {
      if (part.type === 'file' && part.mimetype.startsWith('image/')) {
        const ext = (path.extname(part.filename) || '.jpg').toLowerCase().replace(/[^.\w]/g, '').slice(0, 6) || '.jpg';
        const storedFilename = `${nanoid()}${ext}`;
        const storedPath = path.join(UPLOAD_DIR, storedFilename);

        // Save file
        await pipeline(part.file, createWriteStream(storedPath));

        // Get file stats
        const stats = await fs.stat(storedPath);

        // TODO: Extract EXIF data and generate thumbnail using @memoryink/image-analyzer
        // For now, we'll use placeholder dimensions
        const image = projectService.addImage({
          projectId,
          filename: part.filename,
          originalPath: part.filename,
          storedPath,
          width: 0, // Will be updated when we integrate image-analyzer
          height: 0,
          fileSize: stats.size,
          mimeType: part.mimetype,
          exifData: {},
        });

        uploadedImages.push(image);
      }
    }

    return {
      uploaded: uploadedImages.length,
      images: uploadedImages,
    };
  });
}
