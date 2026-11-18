import { FastifyInstance } from 'fastify';
import * as projectService from '../services/project-service.js';
import { isPageColor, type Page, type Size } from '@memoryink/core';
import { currentUser } from '../plugins/auth.js';
import { parsePageContent } from '../services/page-content.js';

export { parsePageContent };

/** Validate `{ templateId?, content?, background? }`; returns an error message or the parsed update */
export function parseCoverUpdate(body: unknown): projectService.CoverUpdate | string {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const update: projectService.CoverUpdate = {};
  if (b.templateId !== undefined) {
    if (!projectService.isValidTemplateId(b.templateId)) return 'Invalid templateId';
    update.templateId = b.templateId;
  }
  if (b.content !== undefined) {
    const content = parsePageContent(b.content);
    if (!content) return 'Invalid content';
    update.content = content;
  }
  // page colour: '#rrggbb', null (or '') = template colour again
  if (b.background !== undefined) {
    if (b.background === null || b.background === '') update.background = null;
    else if (isPageColor(b.background)) update.background = b.background;
    else return 'Invalid background';
  }
  return update;
}

// Ownership of `/projects/:id*` is checked centrally in plugins/auth.ts (foreign projects → 404)
export async function projectRoutes(fastify: FastifyInstance) {
  // List the projects of the current user
  fastify.get('/projects', async (request) => {
    return projectService.listProjects(currentUser(request).id);
  });

  // Get single project
  fastify.get<{ Params: { id: string } }>('/projects/:id', async (request, reply) => {
    const project = projectService.getProject(request.params.id);
    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }
    return project;
  });

  // Create project
  fastify.post<{
    Body: {
      name: string;
      bookTemplateId: string;
      size: Size;
      bleed?: number;
      fonts?: string[];
      coverTemplateId?: string;
      backCoverTemplateId?: string;
    };
  }>('/projects', async (request, reply) => {
    const { name, bookTemplateId, size, bleed = 3, fonts = [], coverTemplateId, backCoverTemplateId } = request.body ?? {};
    for (const t of [coverTemplateId, backCoverTemplateId]) {
      if (t !== undefined && !projectService.isValidTemplateId(t)) {
        return reply.status(400).send({ error: 'Invalid templateId' });
      }
    }
    return projectService.createProject({
      name, bookTemplateId, size, bleed, fonts, coverTemplateId, backCoverTemplateId,
      ownerId: currentUser(request).id,
    });
  });

  // Update project
  fastify.patch<{
    Params: { id: string };
    Body: {
      name?: string;
      size?: Size;
      bleed?: number;
      fonts?: string[];
    };
  }>('/projects/:id', async (request, reply) => {
    const project = projectService.updateProject(request.params.id, request.body);
    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }
    return project;
  });

  // Delete project
  fastify.delete<{ Params: { id: string } }>('/projects/:id', async (request, reply) => {
    const success = projectService.deleteProject(request.params.id);
    if (!success) {
      return reply.status(404).send({ error: 'Project not found' });
    }
    return { success: true };
  });

  // ============================================
  // Cover / back cover
  // ============================================

  // Change template and/or content of the front cover
  fastify.patch<{ Params: { id: string }; Body: unknown }>('/projects/:id/cover', async (request, reply) => {
    const update = parseCoverUpdate(request.body);
    if (typeof update === 'string') return reply.status(400).send({ error: update });
    const page = projectService.updateCover(request.params.id, 'cover', update);
    if (!page) return reply.status(404).send({ error: 'Project not found' });
    return page;
  });

  // Create or change the back cover (created with the default template if missing)
  fastify.put<{ Params: { id: string }; Body: unknown }>('/projects/:id/back-cover', async (request, reply) => {
    const update = parseCoverUpdate(request.body);
    if (typeof update === 'string') return reply.status(400).send({ error: update });
    const page = projectService.updateCover(request.params.id, 'backCover', update);
    if (!page) return reply.status(404).send({ error: 'Project not found' });
    return page;
  });

  // Remove the back cover
  fastify.delete<{ Params: { id: string } }>('/projects/:id/back-cover', async (request, reply) => {
    if (!projectService.deleteBackCover(request.params.id)) {
      return reply.status(404).send({ error: 'Back cover not found' });
    }
    return { success: true };
  });

  // ============================================
  // Pages
  // ============================================

  // Add page
  fastify.post<{
    Params: { id: string };
    Body: { templateId: string; position: number };
  }>('/projects/:id/pages', async (request, reply) => {
    const project = projectService.getProject(request.params.id);
    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }
    const page = projectService.addPage(request.params.id, request.body.templateId, request.body.position);
    return page;
  });

  // Update page
  fastify.patch<{
    Params: { id: string; pageId: string };
    Body: { templateId?: string; content?: unknown[]; background?: string | null };
  }>('/projects/:id/pages/:pageId', async (request, reply) => {
    const update = parseCoverUpdate(request.body);
    if (typeof update === 'string') return reply.status(400).send({ error: update });
    const page = projectService.updatePage(request.params.id, request.params.pageId, update);
    if (!page) {
      return reply.status(404).send({ error: 'Page not found' });
    }
    return page;
  });

  // Delete page
  fastify.delete<{
    Params: { id: string; pageId: string };
  }>('/projects/:id/pages/:pageId', async (request, reply) => {
    const success = projectService.deletePage(request.params.id, request.params.pageId);
    if (!success) {
      return reply.status(404).send({ error: 'Page not found' });
    }
    return { success: true };
  });

  // ============================================
  // Images
  // ============================================

  // Mark image as used/unused
  fastify.patch<{
    Params: { id: string; imageId: string };
    Body: { used: boolean };
  }>('/projects/:id/images/:imageId', async (request) => {
    projectService.markImageUsed(request.params.id, request.params.imageId, request.body.used);
    return { success: true };
  });

  // Delete image
  fastify.delete<{
    Params: { id: string; imageId: string };
  }>('/projects/:id/images/:imageId', async (request, reply) => {
    const success = projectService.deleteImage(request.params.id, request.params.imageId);
    if (!success) {
      return reply.status(404).send({ error: 'Image not found' });
    }
    return { success: true };
  });
}
