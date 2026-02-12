import { FastifyInstance } from 'fastify';
import * as projectService from '../services/project-service.js';
import type { Size } from '@memoryink/core';

export async function projectRoutes(fastify: FastifyInstance) {
  // List all projects
  fastify.get('/projects', async () => {
    return projectService.listProjects();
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
    };
  }>('/projects', async (request) => {
    const { name, bookTemplateId, size, bleed = 3, fonts = [] } = request.body;
    return projectService.createProject({ name, bookTemplateId, size, bleed, fonts });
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
    Body: { templateId?: string; content?: unknown[] };
  }>('/projects/:id/pages/:pageId', async (request, reply) => {
    const page = projectService.updatePage(
      request.params.id,
      request.params.pageId,
      request.body as { templateId?: string; content?: import('@memoryink/core').Page['content'] }
    );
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
