import { describe, it, expect } from 'vitest';
import { merge3, applyMergeConflict, type BookProject, type Page, type ProjectImage, type MergeConflict } from './index.js';

// ============================================
// Fixtures
// ============================================

function image(id: string, extra: Partial<ProjectImage> = {}): ProjectImage {
  return {
    id,
    metadata: { filename: `${id}.jpg`, path: '', width: 10, height: 10, fileSize: 1, mimeType: 'image/jpeg', exif: {}, sha256: `sha-${id}` },
    used: false,
    ...extra,
  };
}

function page(id: string, slots: Record<string, string> = {}, templateId = 'single'): Page {
  return {
    id,
    templateId,
    content: Object.entries(slots).map(([slotId, v]) =>
      v.startsWith('img:')
        ? { slotId, type: 'image' as const, imageId: v.slice(4), zoom: 1, panX: 0.5, panY: 0.5 }
        : { slotId, type: 'text' as const, text: v },
    ),
  };
}

function project(): BookProject {
  return {
    id: 'p1',
    name: 'Urlaub',
    createdAt: new Date('2026-11-01T10:00:00Z'),
    updatedAt: new Date('2026-11-18T10:00:00Z'),
    bookTemplateId: 'classic',
    size: { width: 210, height: 297, unit: 'mm' },
    bleed: 3,
    cover: page('cover', { title: 'Titel', photo: 'img:i1' }, 'cover-full'),
    pages: [page('a', { s1: 'img:i1' }), page('b', { s1: 'img:i2', t1: 'Text B' }), page('c', { s1: 'img:i3' })],
    images: [image('i1', { used: true }), image('i2', { used: true }), image('i3', { used: true }), image('i4')],
    fonts: ['Inter'],
    exportSettings: { printServiceId: 'saal', dpi: 300 },
  };
}

/** Plain JSON copy (as stored in IndexedDB / on the server) with a change applied */
function edit(p: BookProject, fn: (d: BookProject) => void): BookProject {
  const copy = JSON.parse(JSON.stringify(p)) as BookProject;
  fn(copy);
  return copy;
}

const ids = (p: BookProject) => p.pages.map((x) => x.id);
const pageOf = (p: BookProject, id: string) => p.pages.find((x) => x.id === id)!;
const slot = (p: BookProject, pageId: string, slotId: string) =>
  [p.cover, p.backCover, ...p.pages].find((x) => x?.id === pageId)?.content.find((c) => c.slotId === slotId);

// ============================================
// Tests
// ============================================

describe('merge3: no conflicts', () => {
  it('returns the common state when nothing changed (as plain JSON)', () => {
    const base = project();
    const { merged, conflicts } = merge3(base, project(), project());
    expect(conflicts).toEqual([]);
    expect(merged).toEqual(JSON.parse(JSON.stringify(base)));
    expect(typeof merged.updatedAt).toBe('string');
  });

  it('takes a change of one side (fast-forward both ways)', () => {
    const base = project();
    const changed = edit(base, (d) => (d.name = 'Sommer'));
    expect(merge3(base, changed, base).merged.name).toBe('Sommer');
    expect(merge3(base, base, changed).merged.name).toBe('Sommer');
    expect(merge3(base, changed, base).conflicts).toEqual([]);
  });

  it('identical changes on both sides are no conflict', () => {
    const base = project();
    const both = edit(base, (d) => (d.bleed = 5));
    const { merged, conflicts } = merge3(base, both, both);
    expect(merged.bleed).toBe(5);
    expect(conflicts).toEqual([]);
  });

  it('merges different project fields of both sides', () => {
    const base = project();
    const local = edit(base, (d) => (d.name = 'Lokal'));
    const remote = edit(base, (d) => (d.size = { width: 300, height: 300, unit: 'mm' }));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(merged.name).toBe('Lokal');
    expect(merged.size.width).toBe(300);
    expect(conflicts).toEqual([]);
  });

  it('merges export settings per key', () => {
    const base = project();
    const local = edit(base, (d) => (d.exportSettings = { ...d.exportSettings, dpi: 600 }));
    const remote = edit(base, (d) => (d.exportSettings = { ...d.exportSettings, coverType: 'hardcover' }));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(merged.exportSettings).toEqual({ printServiceId: 'saal', dpi: 600, coverType: 'hardcover' });
    expect(conflicts).toEqual([]);
  });

  it('removing an export setting on one side removes it', () => {
    const base = project();
    const remote = edit(base, (d) => delete d.exportSettings!.printServiceId);
    expect(merge3(base, base, remote).merged.exportSettings).toEqual({ dpi: 300 });
  });

  it('keeps unknown top-level fields (forward compatibility)', () => {
    const base = project();
    const remote = edit(base, (d) => ((d as unknown as Record<string, unknown>).theme = 'dark'));
    expect((merge3(base, base, remote).merged as unknown as Record<string, unknown>).theme).toBe('dark');
  });

  it('edits on different pages are both kept (the main two-device case)', () => {
    const base = project();
    const local = edit(base, (d) => (pageOf(d, 'a').templateId = 'two'));
    const remote = edit(base, (d) => {
      const s = pageOf(d, 'b').content.find((c) => c.slotId === 't1')!;
      if (s.type === 'text') s.text = 'Neu von B';
    });
    const { merged, conflicts } = merge3(base, local, remote);
    expect(pageOf(merged, 'a').templateId).toBe('two');
    expect(slot(merged, 'b', 't1')).toMatchObject({ text: 'Neu von B' });
    expect(conflicts).toEqual([]);
  });

  it('edits on different slots of the same page are both kept', () => {
    const base = project();
    const local = edit(base, (d) => {
      const s = pageOf(d, 'b').content.find((c) => c.slotId === 's1')!;
      if (s.type === 'image') s.zoom = 2;
    });
    const remote = edit(base, (d) => {
      const s = pageOf(d, 'b').content.find((c) => c.slotId === 't1')!;
      if (s.type === 'text') s.text = 'Remote';
    });
    const { merged, conflicts } = merge3(base, local, remote);
    expect(slot(merged, 'b', 's1')).toMatchObject({ zoom: 2 });
    expect(slot(merged, 'b', 't1')).toMatchObject({ text: 'Remote' });
    expect(conflicts).toEqual([]);
  });

  it('template change on one side and slot edit on the other are independent units', () => {
    const base = project();
    const local = edit(base, (d) => (pageOf(d, 'b').templateId = 'grid'));
    const remote = edit(base, (d) => (pageOf(d, 'b').content = pageOf(d, 'b').content.filter((c) => c.slotId !== 't1')));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(pageOf(merged, 'b').templateId).toBe('grid');
    expect(slot(merged, 'b', 't1')).toBeUndefined();
    expect(conflicts).toEqual([]);
  });

  it('merges the cover like a page', () => {
    const base = project();
    const local = edit(base, (d) => (d.cover.templateId = 'cover-split'));
    const remote = edit(base, (d) => {
      const s = d.cover.content.find((c) => c.slotId === 'title')!;
      if (s.type === 'text') s.text = 'Sommer 2026';
    });
    const { merged, conflicts } = merge3(base, local, remote);
    expect(merged.cover.templateId).toBe('cover-split');
    expect(slot(merged, 'cover', 'title')).toMatchObject({ text: 'Sommer 2026' });
    expect(conflicts).toEqual([]);
  });

  it('takes a back cover added on one side', () => {
    const base = project();
    const remote = edit(base, (d) => (d.backCover = page('back', { t: 'Rückseite' })));
    expect(merge3(base, base, remote).merged.backCover?.id).toBe('back');
    expect(merge3(base, remote, base).merged.backCover?.id).toBe('back');
  });

  it('a newer updatedAt is taken from either side', () => {
    const base = project();
    const remote = edit(base, (d) => (d.updatedAt = '2026-11-19T08:00:00.000Z' as unknown as Date));
    const local = edit(base, (d) => (d.updatedAt = '2026-11-18T12:00:00.000Z' as unknown as Date));
    expect(merge3(base, local, remote).merged.updatedAt).toBe('2026-11-19T08:00:00.000Z');
    expect(merge3(base, local, remote).conflicts).toEqual([]);
  });
});

describe('merge3: page list', () => {
  it('applies insertions of both sides at their positions', () => {
    const base = project();
    const local = edit(base, (d) => d.pages.splice(1, 0, page('L')));
    const remote = edit(base, (d) => d.pages.push(page('R')));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(ids(merged)).toEqual(['a', 'L', 'b', 'c', 'R']);
    expect(conflicts).toEqual([]);
  });

  it('inserts remote pages after their predecessor, also at the start', () => {
    const base = project();
    const local = edit(base, (d) => d.pages.push(page('L')));
    const remote = edit(base, (d) => d.pages.unshift(page('R0')));
    expect(ids(merge3(base, local, remote).merged)).toEqual(['R0', 'a', 'b', 'c', 'L']);
  });

  it('applies deletions of both sides', () => {
    const base = project();
    const local = edit(base, (d) => (d.pages = d.pages.filter((p) => p.id !== 'a')));
    const remote = edit(base, (d) => (d.pages = d.pages.filter((p) => p.id !== 'c')));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(ids(merged)).toEqual(['b']);
    expect(conflicts).toEqual([]);
  });

  it('delete vs. change: the changed page stays (remote changed, local deleted)', () => {
    const base = project();
    const local = edit(base, (d) => (d.pages = d.pages.filter((p) => p.id !== 'b')));
    const remote = edit(base, (d) => (pageOf(d, 'b').templateId = 'grid'));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(ids(merged)).toEqual(['a', 'b', 'c']);
    expect(pageOf(merged, 'b').templateId).toBe('grid');
    expect(conflicts).toEqual([]);
  });

  it('delete vs. change: the changed page stays (local changed, remote deleted)', () => {
    const base = project();
    const local = edit(base, (d) => (pageOf(d, 'c').templateId = 'grid'));
    const remote = edit(base, (d) => (d.pages = d.pages.filter((p) => p.id !== 'c')));
    expect(ids(merge3(base, local, remote).merged)).toEqual(['a', 'b', 'c']);
  });

  it('takes a reorder of one side and still applies the insertions of the other', () => {
    const base = project();
    const local = edit(base, (d) => d.pages.push(page('L')));
    const remote = edit(base, (d) => d.pages.reverse());
    const { merged, conflicts } = merge3(base, local, remote);
    // the remote order, L stays behind its predecessor c
    expect(ids(merged)).toEqual(['c', 'L', 'b', 'a']);
    expect(conflicts).toEqual([]);
  });

  it('both reordered differently: the local order wins, the remote order is a conflict', () => {
    const base = project();
    const local = edit(base, (d) => (d.pages = [d.pages[1]!, d.pages[0]!, d.pages[2]!]));
    const remote = edit(base, (d) => d.pages.reverse());
    const { merged, conflicts } = merge3(base, local, remote);
    expect(ids(merged)).toEqual(['b', 'a', 'c']);
    expect(conflicts).toEqual([{ unit: { kind: 'pageOrder' }, winner: 'local', kept: ['b', 'a', 'c'], overwritten: ['c', 'b', 'a'] }]);
  });

  it('with prefer remote the remote order wins', () => {
    const base = project();
    const local = edit(base, (d) => (d.pages = [d.pages[1]!, d.pages[0]!, d.pages[2]!]));
    const remote = edit(base, (d) => d.pages.reverse());
    const { merged, conflicts } = merge3(base, local, remote, { prefer: 'remote' });
    expect(ids(merged)).toEqual(['c', 'b', 'a']);
    expect(conflicts[0]).toMatchObject({ winner: 'remote', overwritten: ['b', 'a', 'c'] });
  });

  it('the same reorder on both sides is no conflict', () => {
    const base = project();
    const both = edit(base, (d) => d.pages.reverse());
    expect(merge3(base, both, both).conflicts).toEqual([]);
  });

  it('moving a page plus a deletion on the other side is no conflict', () => {
    const base = project();
    const local = edit(base, (d) => d.pages.push(d.pages.shift()!)); // b c a
    const remote = edit(base, (d) => (d.pages = d.pages.filter((p) => p.id !== 'b')));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(ids(merged)).toEqual(['c', 'a']);
    expect(conflicts).toEqual([]);
  });
});

describe('merge3: images', () => {
  it('is the union of both image lists', () => {
    const base = project();
    const local = edit(base, (d) => d.images.push(image('L1')));
    const remote = edit(base, (d) => d.images.push(image('R1'), image('R2')));
    const { merged } = merge3(base, local, remote);
    expect(merged.images.map((i) => i.id)).toEqual(['i1', 'i2', 'i3', 'i4', 'L1', 'R1', 'R2']);
  });

  it('drops an image deleted on one side if unchanged and unused', () => {
    const base = project();
    const remote = edit(base, (d) => (d.images = d.images.filter((i) => i.id !== 'i4')));
    expect(merge3(base, base, remote).merged.images.map((i) => i.id)).not.toContain('i4');
  });

  it('keeps a deleted image that the other side uses on a page', () => {
    const base = project();
    const local = edit(base, (d) => (d.images = d.images.filter((i) => i.id !== 'i4')));
    const remote = edit(base, (d) => (pageOf(d, 'c').content = page('c', { s1: 'img:i4' }).content));
    const { merged } = merge3(base, local, remote);
    expect(slot(merged, 'c', 's1')).toMatchObject({ imageId: 'i4' });
    expect(merged.images.map((i) => i.id)).toContain('i4');
  });

  it('keeps a deleted image that the other side changed (group)', () => {
    const base = project();
    const local = edit(base, (d) => (d.images = d.images.filter((i) => i.id !== 'i4')));
    const remote = edit(base, (d) => (d.images.find((i) => i.id === 'i4')!.group = 'Strand'));
    expect(merge3(base, local, remote).merged.images.find((i) => i.id === 'i4')?.group).toBe('Strand');
  });

  it('removing an image and its page on one side removes both', () => {
    const base = project();
    const local = edit(base, (d) => {
      d.pages = d.pages.filter((p) => p.id !== 'c');
      d.images = d.images.filter((i) => i.id !== 'i3');
    });
    const remote = edit(base, (d) => (d.name = 'Anders'));
    const { merged } = merge3(base, local, remote);
    expect(ids(merged)).toEqual(['a', 'b']);
    expect(merged.images.map((i) => i.id)).not.toContain('i3');
  });

  it('recomputes used when the sides disagree', () => {
    const base = project();
    const local = edit(base, (d) => {
      pageOf(d, 'c').content = page('c', { s1: 'img:i4' }).content;
      d.images.find((i) => i.id === 'i4')!.used = true;
      d.images.find((i) => i.id === 'i3')!.used = false;
    });
    const remote = edit(base, (d) => (d.name = 'x'));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(merged.images.find((i) => i.id === 'i4')?.used).toBe(true);
    expect(merged.images.find((i) => i.id === 'i3')?.used).toBe(false);
    expect(conflicts).toEqual([]);
  });

  it('keeps the tray „Zum Einsetzen“ unless the merged pages use the image', () => {
    const base = project();
    // local takes i3 out of page c (→ tray)
    const local = edit(base, (d) => {
      pageOf(d, 'c').content = [];
      const i3 = d.images.find((i) => i.id === 'i3')!;
      i3.used = false;
      i3.pending = true;
    });
    const remote = edit(base, (d) => (d.name = 'x'));
    const { merged } = merge3(base, local, remote);
    expect(merged.images.find((i) => i.id === 'i3')?.pending).toBe(true);

    // the other device placed the image again → out of the tray
    const placedRemote = edit(base, (d) => {
      pageOf(d, 'a').content = page('a', { s1: 'img:i3' }).content;
    });
    const again = merge3(base, local, placedRemote).merged;
    expect(again.images.find((i) => i.id === 'i3')?.pending).toBeUndefined();
  });

  it('a photo in the tray that another page still shows follows the side that changed it', () => {
    const mark = (pending: boolean) => (d: ReturnType<typeof project>) => {
      const i1 = d.images.find((i) => i.id === 'i1')!;
      i1.used = true;
      if (pending) i1.pending = true;
      else delete i1.pending;
    };
    const plainBase = edit(project(), (d) => {
      mark(false)(d);
      pageOf(d, 'a').content = page('a', { s1: 'img:i1' }).content;
    });
    const marked = edit(plainBase, mark(true));
    const renamed = (d: ReturnType<typeof project>) => edit(d, (x) => (x.name = 'x'));
    const pending = (d: { images: { id: string; pending?: boolean }[] }) => d.images.find((i) => i.id === 'i1')!.pending;
    expect(pending(merge3(plainBase, marked, renamed(plainBase)).merged)).toBe(true);
    expect(pending(merge3(plainBase, renamed(plainBase), marked).merged)).toBe(true);
    expect(pending(merge3(marked, renamed(marked), plainBase).merged)).toBeUndefined();
  });

  it('conflicting group: local wins, remote is reported', () => {
    const base = project();
    const local = edit(base, (d) => (d.images[0]!.group = 'A'));
    const remote = edit(base, (d) => (d.images[0]!.group = 'B'));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(merged.images[0]!.group).toBe('A');
    expect(conflicts).toEqual([{ unit: { kind: 'image', imageId: 'i1', field: 'group' }, winner: 'local', kept: 'A', overwritten: 'B' }]);
  });
});

describe('merge3: conflicts (last saved wins)', () => {
  it('same field changed on both sides: local wins, remote value is reported', () => {
    const base = project();
    const local = edit(base, (d) => (d.name = 'Lokal'));
    const remote = edit(base, (d) => (d.name = 'Remote'));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(merged.name).toBe('Lokal');
    expect(conflicts).toEqual([{ unit: { kind: 'field', path: ['name'] }, winner: 'local', kept: 'Lokal', overwritten: 'Remote' }]);
  });

  it('prefer remote: the remote value wins and the local one is reported', () => {
    const base = project();
    const local = edit(base, (d) => (d.name = 'Lokal'));
    const remote = edit(base, (d) => (d.name = 'Remote'));
    const { merged, conflicts } = merge3(base, local, remote, { prefer: 'remote' });
    expect(merged.name).toBe('Remote');
    expect(conflicts[0]).toMatchObject({ winner: 'remote', kept: 'Remote', overwritten: 'Lokal' });
  });

  it('same slot text: one conflict for the slot, other units merged', () => {
    const base = project();
    const local = edit(base, (d) => {
      d.pages[1]!.content = page('b', { s1: 'img:i2', t1: 'Lokal' }).content;
      d.bleed = 4;
    });
    const remote = edit(base, (d) => {
      d.pages[1]!.content = page('b', { s1: 'img:i2', t1: 'Remote' }).content;
      d.fonts = ['Inter', 'Lora'];
    });
    const { merged, conflicts } = merge3(base, local, remote);
    expect(slot(merged, 'b', 't1')).toMatchObject({ text: 'Lokal' });
    expect(merged.bleed).toBe(4);
    expect(merged.fonts).toEqual(['Inter', 'Lora']);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ unit: { kind: 'slot', pageId: 'b', slotId: 't1' }, overwritten: { text: 'Remote' } });
  });

  it('image slot: zoom on one side vs. other image on the other is one conflict', () => {
    const base = project();
    const local = edit(base, (d) => {
      const s = d.pages[0]!.content[0]!;
      if (s.type === 'image') s.zoom = 1.5;
    });
    const remote = edit(base, (d) => {
      const s = d.pages[0]!.content[0]!;
      if (s.type === 'image') s.imageId = 'i4';
    });
    const { merged, conflicts } = merge3(base, local, remote);
    expect(slot(merged, 'a', 's1')).toMatchObject({ imageId: 'i1', zoom: 1.5 });
    expect(conflicts.map((c) => c.unit)).toEqual([{ kind: 'slot', pageId: 'a', slotId: 's1' }]);
  });

  it('cleared slot vs. changed slot is a conflict', () => {
    const base = project();
    const local = edit(base, (d) => (d.pages[1]!.content = d.pages[1]!.content.filter((c) => c.slotId !== 't1')));
    const remote = edit(base, (d) => (d.pages[1]!.content = page('b', { s1: 'img:i2', t1: 'Remote' }).content));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(slot(merged, 'b', 't1')).toBeUndefined();
    expect(conflicts[0]).toMatchObject({ kept: undefined, overwritten: { text: 'Remote' } });
  });

  it('page template conflict', () => {
    const base = project();
    const local = edit(base, (d) => (d.pages[2]!.templateId = 'two'));
    const remote = edit(base, (d) => (d.pages[2]!.templateId = 'three'));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(pageOf(merged, 'c').templateId).toBe('two');
    expect(conflicts).toEqual([{ unit: { kind: 'pageTemplate', pageId: 'c' }, winner: 'local', kept: 'two', overwritten: 'three' }]);
  });

  it('page colour is its own unit: merges with a template change of the other side', () => {
    const base = project();
    const local = edit(base, (d) => (d.pages[2]!.background = '#112233'));
    const remote = edit(base, (d) => (d.pages[2]!.templateId = 'three'));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(pageOf(merged, 'c')).toMatchObject({ background: '#112233', templateId: 'three' });
    expect(conflicts).toEqual([]);
    // removed on one side, unchanged on the other → removed
    const cleared = merge3(merged, edit(merged, (d) => delete d.pages[2]!.background), merged).merged;
    expect('background' in pageOf(cleared, 'c')).toBe(false);
    // old projects without the field stay without it
    expect('background' in pageOf(merge3(base, base, base).merged, 'a')).toBe(false);
  });

  it('page colour conflict, restore the other colour (and the template colour)', () => {
    const base = project();
    const local = edit(base, (d) => (d.cover.background = '#ffffff'));
    const remote = edit(base, (d) => (d.cover.background = '#000000'));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(merged.cover.background).toBe('#ffffff');
    expect(conflicts).toEqual([
      { unit: { kind: 'pageBackground', pageId: merged.cover.id }, winner: 'local', kept: '#ffffff', overwritten: '#000000' },
    ]);
    expect(applyMergeConflict(merged, conflicts[0]!)!.cover.background).toBe('#000000');
    const toTemplate = { ...conflicts[0]!, overwritten: undefined };
    expect('background' in applyMergeConflict(merged, toTemplate)!.cover).toBe(false);
  });

  it('image edits are part of the slot unit; old slots without them stay unchanged', () => {
    const base = project();
    const local = edit(base, (d) => {
      const c = d.pages[0]!.content.find((x) => x.type === 'image') as { rotation?: number; filter?: string };
      c.rotation = 90;
      c.filter = 'sepia';
    });
    const remote = edit(base, (d) => (d.pages[1]!.templateId = 'two'));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(conflicts).toEqual([]);
    expect(merged.pages[0]!.content.find((x) => x.type === 'image')).toMatchObject({ rotation: 90, filter: 'sepia' });
    expect(merged.pages[1]!.templateId).toBe('two');
    expect(JSON.stringify(merge3(base, base, base).merged.pages)).not.toMatch(/rotation|flipX|filter/);
  });

  it('export setting conflict per key', () => {
    const base = project();
    const local = edit(base, (d) => (d.exportSettings!.dpi = 600));
    const remote = edit(base, (d) => (d.exportSettings!.dpi = 150));
    const { conflicts } = merge3(base, local, remote);
    expect(conflicts.map((c) => c.unit)).toEqual([{ kind: 'field', path: ['exportSettings', 'dpi'] }]);
  });

  it('a replaced cover (new id) on both sides is one whole-value conflict', () => {
    const base = project();
    const local = edit(base, (d) => (d.cover = page('cover-l', {}, 'cover-a')));
    const remote = edit(base, (d) => (d.cover = page('cover-r', {}, 'cover-b')));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(merged.cover.id).toBe('cover-l');
    expect(conflicts.map((c) => c.unit)).toEqual([{ kind: 'field', path: ['cover'] }]);
  });

  it('back cover removed on one side and changed on the other stays', () => {
    const base = edit(project(), (d) => (d.backCover = page('back', { t: 'x' })));
    const local = edit(base, (d) => delete d.backCover);
    const remote = edit(base, (d) => (d.backCover!.templateId = 'other'));
    expect(merge3(base, local, remote).merged.backCover?.templateId).toBe('other');
  });

  it('without base every difference is a conflict, nothing is lost', () => {
    const local = edit(project(), (d) => {
      d.name = 'Lokal';
      d.pages.push(page('L'));
    });
    const remote = edit(project(), (d) => {
      d.name = 'Remote';
      d.pages.push(page('R'));
    });
    const { merged, conflicts } = merge3(null, local, remote);
    expect(merged.name).toBe('Lokal');
    expect(ids(merged)).toEqual(['a', 'b', 'c', 'L', 'R']);
    expect(conflicts.map((c) => c.unit)).toEqual([{ kind: 'field', path: ['name'] }]);
  });

  it('reports images an overwritten slot needs that are not in the result', () => {
    const base = project();
    // local deletes i4 and puts text into slot s1 of page c; remote puts i4 there
    const local = edit(base, (d) => {
      d.pages[2]!.content = page('c', { s1: 'Text statt Bild' }).content;
      d.images = d.images.filter((i) => i.id !== 'i4' && i.id !== 'i3');
    });
    const remote = edit(base, (d) => (d.pages[2]!.content = page('c', { s1: 'img:i4' }).content));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(merged.images.map((i) => i.id)).not.toContain('i4');
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.images?.map((i) => i.id)).toEqual(['i4']);
  });

  it('does not modify its inputs', () => {
    const base = project();
    const local = edit(base, (d) => (d.name = 'L'));
    const remote = edit(base, (d) => d.pages.reverse());
    const snapshot = JSON.stringify([base, local, remote]);
    merge3(base, local, remote);
    expect(JSON.stringify([base, local, remote])).toBe(snapshot);
  });
});

describe('applyMergeConflict', () => {
  function conflictsOf(fnL: (d: BookProject) => void, fnR: (d: BookProject) => void) {
    const base = project();
    return merge3(base, edit(base, fnL), edit(base, fnR));
  }

  it('restores a project field', () => {
    const { merged, conflicts } = conflictsOf((d) => (d.name = 'L'), (d) => (d.name = 'R'));
    expect(applyMergeConflict(merged, conflicts[0]!)!.name).toBe('R');
  });

  it('restores a nested export setting and removes one that was absent', () => {
    const { merged, conflicts } = conflictsOf(
      (d) => (d.exportSettings!.dpi = 600),
      (d) => delete d.exportSettings!.dpi,
    );
    expect(applyMergeConflict(merged, conflicts[0]!)!.exportSettings).toEqual({ printServiceId: 'saal' });
  });

  it('restores slot content, also into a later state of the project', () => {
    const { merged, conflicts } = conflictsOf(
      (d) => (d.pages[1]!.content = page('b', { s1: 'img:i2', t1: 'L' }).content),
      (d) => (d.pages[1]!.content = page('b', { s1: 'img:i2', t1: 'R' }).content),
    );
    const later = edit(merged, (d) => (d.name = 'später'));
    const restored = applyMergeConflict(later, conflicts[0]!)!;
    expect(slot(restored, 'b', 't1')).toMatchObject({ text: 'R' });
    expect(restored.name).toBe('später');
  });

  it('restores a cleared slot as cleared and re-adds a missing image', () => {
    const base = project();
    const local = edit(base, (d) => {
      d.pages[2]!.content = page('c', { s1: 'Text' }).content;
      d.images = d.images.filter((i) => i.id !== 'i4' && i.id !== 'i3');
    });
    const remote = edit(base, (d) => (d.pages[2]!.content = page('c', { s1: 'img:i4' }).content));
    const { merged, conflicts } = merge3(base, local, remote);
    const restored = applyMergeConflict(merged, conflicts[0]!)!;
    expect(slot(restored, 'c', 's1')).toMatchObject({ imageId: 'i4' });
    expect(restored.images.map((i) => i.id)).toContain('i4');

    const cleared: MergeConflict = { ...conflicts[0]!, overwritten: undefined, images: undefined };
    expect(slot(applyMergeConflict(merged, cleared)!, 'c', 's1')).toBeUndefined();
  });

  it('restores a page template', () => {
    const { merged, conflicts } = conflictsOf((d) => (d.pages[0]!.templateId = 'x'), (d) => (d.pages[0]!.templateId = 'y'));
    expect(pageOf(applyMergeConflict(merged, conflicts[0]!)!, 'a').templateId).toBe('y');
  });

  it('restores the page order of the existing pages, new pages keep their place', () => {
    const { merged, conflicts } = conflictsOf(
      (d) => (d.pages = [d.pages[1]!, d.pages[0]!, d.pages[2]!]),
      (d) => d.pages.reverse(),
    );
    const later = edit(merged, (d) => d.pages.splice(1, 0, page('new')));
    expect(ids(applyMergeConflict(later, conflicts[0]!)!)).toEqual(['c', 'new', 'b', 'a']);
  });

  it('restores an image group', () => {
    const { merged, conflicts } = conflictsOf((d) => (d.images[0]!.group = 'A'), (d) => (d.images[0]!.group = 'B'));
    expect(applyMergeConflict(merged, conflicts[0]!)!.images[0]!.group).toBe('B');
  });

  it('returns null if the page or image is gone', () => {
    const { merged, conflicts } = conflictsOf((d) => (d.pages[0]!.templateId = 'x'), (d) => (d.pages[0]!.templateId = 'y'));
    const without = edit(merged, (d) => (d.pages = d.pages.filter((p) => p.id !== 'a')));
    expect(applyMergeConflict(without, conflicts[0]!)).toBeNull();
    const img = conflictsOf((d) => (d.images[0]!.group = 'A'), (d) => (d.images[0]!.group = 'B'));
    expect(applyMergeConflict(edit(img.merged, (d) => d.images.shift()), img.conflicts[0]!)).toBeNull();
  });

  it('does not modify the project passed in', () => {
    const { merged, conflicts } = conflictsOf((d) => (d.name = 'L'), (d) => (d.name = 'R'));
    applyMergeConflict(merged, conflicts[0]!);
    expect(merged.name).toBe('L');
  });
});

describe('merge3: own templates', () => {
  const tpl = (id: string, x = 0) => ({ id, name: `Vorlage ${id}`, category: 'custom', slots: [{ id: 's1', type: 'image' as const, x, y: 0, width: 50, height: 50 }] });

  it('unites templates added on both sides', () => {
    const base = project();
    const local = edit(base, (d) => {
      d.templates = [tpl('custom-a')];
      d.pages[0]!.templateId = 'custom-a';
    });
    const remote = edit(base, (d) => {
      d.templates = [tpl('custom-b')];
      d.pages[2]!.templateId = 'custom-b';
    });
    const { merged, conflicts } = merge3(base, local, remote);
    expect(merged.templates!.map((t) => t.id).sort()).toEqual(['custom-a', 'custom-b']);
    expect(conflicts).toEqual([]);
  });

  it('takes the changed side and reports a conflict if both changed one template', () => {
    const base = edit(project(), (d) => {
      d.templates = [tpl('custom-a')];
      d.pages[0]!.templateId = 'custom-a';
    });
    const remote = edit(base, (d) => (d.templates = [tpl('custom-a', 10)]));
    expect(merge3(base, base, remote).merged.templates![0]!.slots[0]!.x).toBe(10);

    const local = edit(base, (d) => (d.templates = [tpl('custom-a', 20)]));
    const { merged, conflicts } = merge3(base, local, remote);
    expect(merged.templates![0]!.slots[0]!.x).toBe(20);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.unit).toEqual({ kind: 'template', templateId: 'custom-a' });
    const restored = applyMergeConflict(merged, conflicts[0]!)!;
    expect(restored.templates![0]!.slots[0]!.x).toBe(10);
  });

  it('drops a copy deleted on one side unless a merged page still uses it', () => {
    const base = edit(project(), (d) => {
      d.templates = [tpl('custom-a')];
      d.pages[0]!.templateId = 'custom-a';
    });
    // local switched the page back and dropped the copy; remote left everything alone
    const local = edit(base, (d) => {
      d.pages[0]!.templateId = 'single';
      delete d.templates;
    });
    expect(merge3(base, local, base).merged.templates).toBeUndefined();
    // remote put the template on another page meanwhile: the copy stays
    const remote = edit(base, (d) => (d.pages[1]!.templateId = 'custom-a'));
    expect(merge3(base, local, remote).merged.templates!.map((t) => t.id)).toEqual(['custom-a']);
  });
});
