import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { FastifyInstance } from 'fastify';

// The DB module opens DATA_DIR/memoryink.db on import — point it to a temp dir first
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-test-'));
process.env.DATA_DIR = dataDir;
process.env.EXPORT_DIR = path.join(dataDir, 'exports');
process.env.UPLOAD_DIR = path.join(dataDir, 'uploads');
process.env.TEMP_DIR = path.join(dataDir, 'tmp');

const { parsePageContent } = await import('./projects.js');
const { buildApp } = await import('../app.js');
const { parseAuthConfig } = await import('../auth/config.js');
const service = await import('../services/project-service.js');
const { closeDb } = await import('../db/schema.js');

let app: FastifyInstance;

beforeAll(async () => {
  // MEMORYINK_AUTH=none: everything runs as the implicit user "local"
  app = await buildApp({ auth: parseAuthConfig({}) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const baseProject = {
  name: 'Urlaub',
  bookTemplateId: 'travel-adventure',
  size: { width: 210, height: 210, unit: 'mm' as const },
  bleed: 3,
};

async function create(extra: Record<string, unknown> = {}) {
  const res = await app.inject({ method: 'POST', url: '/projects', payload: { ...baseProject, ...extra } });
  expect(res.statusCode).toBe(200);
  return res.json();
}

describe('project service: cover and back cover', () => {
  it('creates a project with cover template and optional back cover', () => {
    const plain = service.createProject(baseProject);
    expect(plain.cover.templateId).toBe(service.DEFAULT_COVER_TEMPLATE);
    expect(plain.backCover).toBeUndefined();
    expect(plain.pages).toEqual([]);

    const withBack = service.createProject({ ...baseProject, coverTemplateId: 'cover-title', backCoverTemplateId: 'back-cover' });
    expect(withBack.cover.templateId).toBe('cover-title');
    expect(withBack.backCover?.templateId).toBe('back-cover');
    expect(withBack.backCover?.content).toEqual([]);
  });

  it('keeps cover and back cover out of the content pages', () => {
    const p = service.createProject({ ...baseProject, backCoverTemplateId: 'back-cover' });
    service.addPage(p.id, 'full-bleed', 0);
    service.addPage(p.id, 'two-landscape', 1);
    const loaded = service.getProject(p.id)!;
    expect(loaded.pages.map((pg) => pg.templateId)).toEqual(['full-bleed', 'two-landscape']);
    expect(loaded.backCover).toBeDefined();
    const listed = service.listProjects().find((x) => x.id === p.id)!;
    expect(listed.pageCount).toBe(2);
  });

  it('creates the back cover on first update and changes its template later', () => {
    const p = service.createProject(baseProject);
    const created = service.updateCover(p.id, 'backCover', {})!;
    expect(created.templateId).toBe(service.DEFAULT_BACK_COVER_TEMPLATE);

    const content = [{ slotId: 'text', type: 'text' as const, text: 'Ende' }];
    service.updateCover(p.id, 'backCover', { content });
    const changed = service.updateCover(p.id, 'backCover', { templateId: 'back-cover-photo' })!;
    expect(changed.id).toBe(created.id);
    expect(changed.templateId).toBe('back-cover-photo');
    expect(changed.content).toEqual(content); // content is kept on template change

    expect(service.getProject(p.id)!.backCover).toEqual(changed);
  });

  it('changes the front cover template without touching content pages', () => {
    const p = service.createProject(baseProject);
    service.addPage(p.id, 'full-bleed', 0);
    const cover = service.updateCover(p.id, 'cover', { templateId: 'cover-title' })!;
    expect(cover.id).toBe(p.cover.id);
    const loaded = service.getProject(p.id)!;
    expect(loaded.cover.templateId).toBe('cover-title');
    expect(loaded.pages).toHaveLength(1);
    expect(loaded.pages[0]!.templateId).toBe('full-bleed');
  });

  it('deletes only the back cover', () => {
    const p = service.createProject({ ...baseProject, backCoverTemplateId: 'back-cover' });
    expect(service.deleteBackCover(p.id)).toBe(true);
    expect(service.deleteBackCover(p.id)).toBe(false);
    const loaded = service.getProject(p.id)!;
    expect(loaded.backCover).toBeUndefined();
    expect(loaded.cover.id).toBe(p.cover.id);
  });

  it('returns null for unknown projects', () => {
    expect(service.updateCover('nope', 'cover', { templateId: 'x' })).toBeNull();
  });

  it('allows only one back cover per project (unique index)', () => {
    const p = service.createProject({ ...baseProject, backCoverTemplateId: 'back-cover' });
    service.updateCover(p.id, 'backCover', { templateId: 'other' });
    const back = service.getProject(p.id)!.backCover!;
    expect(back.templateId).toBe('other');
  });

  it('does not update pages of another project', () => {
    const a = service.createProject(baseProject);
    const b = service.createProject(baseProject);
    const page = service.addPage(a.id, 'full-bleed', 0);
    expect(service.updatePage(b.id, page.id, { templateId: 'x' })).toBeNull();
    expect(service.getProject(a.id)!.pages[0]!.templateId).toBe('full-bleed');
  });
});

describe('routes: /projects/:id/cover and /projects/:id/back-cover', () => {
  it('PATCH /cover changes template and content', async () => {
    const p = await create();
    const res = await app.inject({
      method: 'PATCH',
      url: `/projects/${p.id}/cover`,
      payload: { templateId: 'cover-title', content: [{ slotId: 'title', type: 'text', text: 'Hallo' }] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: p.cover.id, templateId: 'cover-title' });

    const loaded = (await app.inject({ method: 'GET', url: `/projects/${p.id}` })).json();
    expect(loaded.cover.content[0].text).toBe('Hallo');
  });

  it('PUT /back-cover creates, updates; DELETE removes', async () => {
    const p = await create({ coverTemplateId: 'cover-title' });
    expect(p.cover.templateId).toBe('cover-title');
    expect(p.backCover).toBeUndefined();

    const put1 = await app.inject({ method: 'PUT', url: `/projects/${p.id}/back-cover`, payload: {} });
    expect(put1.statusCode).toBe(200);
    expect(put1.json().templateId).toBe('back-cover');

    const put2 = await app.inject({
      method: 'PUT',
      url: `/projects/${p.id}/back-cover`,
      payload: { templateId: 'back-cover-photo', content: [{ slotId: 'photo', type: 'image', imageId: 'img1' }] },
    });
    expect(put2.json()).toMatchObject({ id: put1.json().id, templateId: 'back-cover-photo' });

    const loaded = (await app.inject({ method: 'GET', url: `/projects/${p.id}` })).json();
    expect(loaded.backCover.content).toEqual([{ slotId: 'photo', type: 'image', imageId: 'img1' }]);

    expect((await app.inject({ method: 'DELETE', url: `/projects/${p.id}/back-cover` })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `/projects/${p.id}/back-cover` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/projects/${p.id}` })).json().backCover).toBeUndefined();
  });

  it('rejects invalid template IDs and content', async () => {
    const p = await create();
    const bad = [
      { templateId: '../etc/passwd' },
      { templateId: 42 },
      { content: 'nope' },
      { content: [{ slotId: 'a', type: 'video' }] },
      { content: [{ slotId: 'a', type: 'image' }] },
    ];
    for (const payload of bad) {
      const res = await app.inject({ method: 'PATCH', url: `/projects/${p.id}/cover`, payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    const res = await app.inject({ method: 'POST', url: '/projects', payload: { ...baseProject, coverTemplateId: 'a b' } });
    expect(res.statusCode).toBe(400);
    // nothing was changed
    expect((await app.inject({ method: 'GET', url: `/projects/${p.id}` })).json().cover.templateId).toBe('full-bleed');
  });

  it('returns 404 for unknown projects', async () => {
    expect((await app.inject({ method: 'PATCH', url: '/projects/nope/cover', payload: { templateId: 'x' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PUT', url: '/projects/nope/back-cover', payload: {} })).statusCode).toBe(404);
  });

  it('PATCH /pages/:pageId validates its body too', async () => {
    const p = await create();
    const page = (await app.inject({ method: 'POST', url: `/projects/${p.id}/pages`, payload: { templateId: 'full-bleed', position: 0 } })).json();
    expect((await app.inject({ method: 'PATCH', url: `/projects/${p.id}/pages/${page.id}`, payload: { content: 5 } })).statusCode).toBe(400);
    const ok = await app.inject({ method: 'PATCH', url: `/projects/${p.id}/pages/${page.id}`, payload: { templateId: 'grid-4' } });
    expect(ok.json().templateId).toBe('grid-4');
  });

  it('keeps the page colour (background) of pages and covers', async () => {
    const p = await create();
    const page = (await app.inject({ method: 'POST', url: `/projects/${p.id}/pages`, payload: { templateId: 'full-bleed', position: 0 } })).json();
    const url = `/projects/${p.id}/pages/${page.id}`;
    expect((await app.inject({ method: 'PATCH', url, payload: { background: 'red' } })).statusCode).toBe(400);
    const set = await app.inject({ method: 'PATCH', url, payload: { background: '#336699' } });
    expect(set.json().background).toBe('#336699');
    // a later content change does not lose the colour
    await app.inject({ method: 'PATCH', url, payload: { content: [{ slotId: 'main', type: 'image', imageId: 'i' }] } });
    const cover = await app.inject({ method: 'PATCH', url: `/projects/${p.id}/cover`, payload: { background: '#f0e0d0' } });
    expect(cover.json().background).toBe('#f0e0d0');
    const back = await app.inject({ method: 'PUT', url: `/projects/${p.id}/back-cover`, payload: { background: '#101010' } });
    expect(back.json().background).toBe('#101010');

    const loaded = (await app.inject({ method: 'GET', url: `/projects/${p.id}` })).json();
    expect(loaded.pages[0].background).toBe('#336699');
    expect(loaded.cover.background).toBe('#f0e0d0');
    expect(loaded.backCover.background).toBe('#101010');

    // null removes it again (template colour), the field disappears
    const cleared = await app.inject({ method: 'PATCH', url, payload: { background: null } });
    expect(cleared.json()).not.toHaveProperty('background');
    expect((await app.inject({ method: 'GET', url: `/projects/${p.id}` })).json().pages[0]).not.toHaveProperty('background');
  });
});

describe('parsePageContent', () => {
  it('accepts image and text content', () => {
    expect(parsePageContent([])).toEqual([]);
    expect(parsePageContent([{ slotId: 'a', type: 'image', imageId: 'i', zoom: 1.2 }, { slotId: 'b', type: 'text', text: '' }])).toHaveLength(2);
  });
  it('rejects malformed content', () => {
    expect(parsePageContent(null)).toBeNull();
    expect(parsePageContent([null])).toBeNull();
    expect(parsePageContent([{ slotId: '', type: 'text', text: '' }])).toBeNull();
    expect(parsePageContent(new Array(201).fill({ slotId: 'a', type: 'text', text: '' }))).toBeNull();
  });
  it('checks the optional image edits', () => {
    const img = (extra: Record<string, unknown>) => [{ slotId: 'a', type: 'image', imageId: 'i', ...extra }];
    expect(parsePageContent(img({ rotation: 90, flipX: true, filter: 'sepia' }))).toHaveLength(1);
    expect(parsePageContent(img({ rotation: 0, flipX: false, filter: 'grayscale' }))).toHaveLength(1);
    expect(parsePageContent(img({ rotation: 45 }))).toBeNull();
    expect(parsePageContent(img({ flipX: 'yes' }))).toBeNull();
    expect(parsePageContent(img({ filter: 'blur(5px)' }))).toBeNull();
    expect(parsePageContent(img({ fit: 'contain' }))).toHaveLength(1);
    expect(parsePageContent(img({ fit: 'stretch' }))).toBeNull();
  });
});
