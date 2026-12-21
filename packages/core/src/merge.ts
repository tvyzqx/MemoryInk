/**
 * Three-way merge of project documents for the cloud sync (docs/cloud-sync.md, section 7).
 *
 * `merge3(base, local, remote)` merges per unit, not per document:
 *
 * | Unit                       | Key                 | Rule                                                        |
 * |----------------------------|---------------------|-------------------------------------------------------------|
 * | project field              | field (exportSettings per key) | one side changed → take it; both → conflict      |
 * | page order                 | list of page ids    | insertions/deletions of both sides; order of the side that changed it (both → winner) |
 * | page template              | page id             | like a field                                                |
 * | page colour (`background`) | page id             | like a field                                                |
 * | master (`masterId`)        | page id             | like a field; the list `masters` is one project field       |
 * | slot content               | page id + slot id   | like a field (image + zoom/pan, text + style as one value)  |
 * | image (metadata, group)    | image id + field    | like a field; list = union                                  |
 * | own template (`templates`) | template id         | like a field; list = union (a copy unused on both sides is dropped) |
 * | delete vs. change          | page id / image id  | the change wins, the element stays                          |
 *
 * An image deleted on one side is only dropped if the other side did not change it and no page of
 * the merged result uses it. A conflict (both sides changed the same unit differently) is resolved
 * by "last saved wins": the preferred side (default `local` — the device that merges and pushes
 * now) wins, the other value is reported in `conflicts` and can be restored with
 * `applyMergeConflict`. The function is pure; inputs are not modified, the result is plain JSON
 * (dates as ISO strings).
 */
import type { AnySlotContent, BookProject, Page, PageTemplate, ProjectImage } from './index.js';
import { masterImageIds, type MasterPage } from './masters.js';

export type MergeSide = 'local' | 'remote';

export type MergeUnit =
  /** Project field; `path` is `['name']`, `['exportSettings', 'dpi']`, `['cover']` (cover replaced as a whole), … */
  | { kind: 'field'; path: string[] }
  | { kind: 'pageOrder' }
  | { kind: 'pageTemplate'; pageId: string }
  | { kind: 'pageBackground'; pageId: string }
  | { kind: 'pageMaster'; pageId: string }
  | { kind: 'slot'; pageId: string; slotId: string }
  | { kind: 'image'; imageId: string; field: 'metadata' | 'group' }
  | { kind: 'template'; templateId: string };

export interface MergeConflict {
  unit: MergeUnit;
  /** Side whose value is in the merged result */
  winner: MergeSide;
  /** Value in the merged result (`undefined` = absent) */
  kept: unknown;
  /** Value of the losing side — restore it with `applyMergeConflict` (`undefined` = absent) */
  overwritten: unknown;
  /** Images used by `overwritten` that are not part of the merged result (re-added on restore) */
  images?: ProjectImage[];
}

export interface MergeOptions {
  /** Side that wins conflicts ("last saved"); default `local` */
  prefer?: MergeSide;
}

export interface MergeResult<T> {
  merged: T;
  conflicts: MergeConflict[];
}

type Json = Record<string, unknown>;
type DocPage = Page & Json;
type Doc = Json & {
  id: string;
  cover?: DocPage;
  backCover?: DocPage;
  pages?: DocPage[];
  images?: ProjectImage[];
  exportSettings?: Json;
  templates?: PageTemplate[];
  masters?: MasterPage[];
  updatedAt?: string;
};

/** Keys merged by dedicated rules (everything else is a plain project field) */
const SPECIAL_KEYS = new Set(['id', 'createdAt', 'updatedAt', 'cover', 'backCover', 'pages', 'images', 'exportSettings', 'templates']);

// ============================================
// Helpers
// ============================================

function plain<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function canonical(value: unknown): string {
  if (value === undefined) return 'undefined';
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Json).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

function eq(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

function same<T>(a: T[], b: T[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

class Merger {
  readonly conflicts: MergeConflict[] = [];

  constructor(readonly prefer: MergeSide) {}

  /**
   * Field rule: equal → keep; only one side changed → take it; both changed differently →
   * the preferred side wins and a conflict is recorded. Without base every difference conflicts.
   */
  pick<V>(unit: MergeUnit, hasBase: boolean, base: V | undefined, local: V | undefined, remote: V | undefined): V | undefined {
    if (eq(local, remote)) return local;
    if (hasBase && eq(local, base)) return remote;
    if (hasBase && eq(remote, base)) return local;
    const winner = this.prefer;
    const kept = winner === 'local' ? local : remote;
    const overwritten = winner === 'local' ? remote : local;
    this.conflicts.push({ unit, winner, kept: plain(kept), overwritten: plain(overwritten) });
    return kept;
  }

  side<V>(local: V, remote: V): [V, V] {
    return this.prefer === 'local' ? [local, remote] : [remote, local];
  }
}

/**
 * Merged order: the list of the side that reordered (the preferred one if both or neither did) is
 * the skeleton; survivors missing there are inserted after their predecessor in the other list
 * (after the skeleton's own insertions at that place).
 */
function mergeOrder(m: Merger, base: string[] | null, local: string[], remote: string[], survivors: Set<string>): string[] {
  // "Changed the order" = the relative order of the elements all three lists share differs from base
  const common = new Set(base ? base.filter((id) => local.includes(id) && remote.includes(id)) : []);
  const seq = (ids: string[]) => ids.filter((id) => common.has(id));
  const localChanged = !base || !same(seq(local), seq(base));
  const remoteChanged = !base || !same(seq(remote), seq(base));
  let [skeleton, other] = m.side(local, remote);
  const [preferredChanged, otherChanged] = m.side(localChanged, remoteChanged);
  if (!preferredChanged && otherChanged) [skeleton, other] = [other, skeleton];
  const result = skeleton.filter((id) => survivors.has(id));
  const otherSet = new Set(other);
  let anchor = -1;
  for (const id of other) {
    if (!survivors.has(id)) continue;
    const at = result.indexOf(id);
    if (at >= 0) {
      anchor = at;
      continue;
    }
    // after the anchor and after the skeleton's own insertions that follow it
    let at2 = anchor + 1;
    while (at2 < result.length && !otherSet.has(result[at2]!)) at2++;
    result.splice(at2, 0, id);
    anchor = at2;
  }
  // survivors in neither list cannot happen; keep them anyway at the end
  for (const id of survivors) if (!result.includes(id)) result.push(id);
  return result;
}

// ============================================
// Pages
// ============================================

function mergePage(m: Merger, base: DocPage | undefined, local: DocPage, remote: DocPage): DocPage {
  const hasBase = base !== undefined;
  const pageId = local.id;
  const templateId = m.pick({ kind: 'pageTemplate', pageId }, hasBase, base?.templateId, local.templateId, remote.templateId)!;

  const bySlot = (p: DocPage | undefined) => new Map((p?.content ?? []).map((c) => [c.slotId, c]));
  const b = bySlot(base);
  const l = bySlot(local);
  const r = bySlot(remote);
  const content: AnySlotContent[] = [];
  const slotIds = [...l.keys(), ...[...r.keys()].filter((id) => !l.has(id)), ...[...b.keys()].filter((id) => !l.has(id) && !r.has(id))];
  for (const slotId of slotIds) {
    const value = m.pick({ kind: 'slot', pageId, slotId }, hasBase, b.get(slotId), l.get(slotId), r.get(slotId));
    if (value !== undefined) content.push(value);
  }
  const background = m.pick({ kind: 'pageBackground', pageId }, hasBase, base?.background, local.background, remote.background);
  const [winner] = m.side(local, remote);
  const page: DocPage = { ...plain(winner), templateId, content: plain(content) };
  if (background === undefined) delete page.background;
  else page.background = background;
  const masterId = m.pick({ kind: 'pageMaster', pageId }, hasBase, base?.masterId, local.masterId, remote.masterId);
  if (masterId === undefined) delete page.masterId;
  else page.masterId = masterId;
  return page;
}

/** Cover / back cover: merged as a page if the ids match, otherwise as a whole value */
function mergeFixedPage(m: Merger, key: 'cover' | 'backCover', base: Doc | null, local: Doc, remote: Doc): DocPage | undefined {
  const b = base?.[key];
  const l = local[key];
  const r = remote[key];
  if (l && r && l.id === r.id) return mergePage(m, b && b.id === l.id ? b : undefined, l, r);
  // Delete vs. change: the change wins
  if (base && b) {
    if (!l && r && !eq(r, b)) return plain(r);
    if (!r && l && !eq(l, b)) return plain(l);
  }
  return plain(m.pick({ kind: 'field', path: [key] }, base !== null, b, l, r));
}

function mergeContentPages(m: Merger, base: Doc | null, local: Doc, remote: Doc): DocPage[] {
  const b = new Map((base?.pages ?? []).map((p) => [p.id, p]));
  const l = new Map((local.pages ?? []).map((p) => [p.id, p]));
  const r = new Map((remote.pages ?? []).map((p) => [p.id, p]));
  const merged = new Map<string, DocPage>();
  for (const id of new Set([...l.keys(), ...r.keys()])) {
    const bp = b.get(id);
    const lp = l.get(id);
    const rp = r.get(id);
    if (lp && rp) merged.set(id, mergePage(m, bp, lp, rp));
    else if (lp) {
      // remote deleted it (or it is new locally): keep unless remote deleted an unchanged page
      if (!bp || !eq(lp, bp)) merged.set(id, plain(lp));
    } else if (rp) {
      if (!bp || !eq(rp, bp)) merged.set(id, plain(rp));
    }
  }

  const baseIds = base ? (base.pages ?? []).map((p) => p.id) : null;
  const localIds = (local.pages ?? []).map((p) => p.id);
  const remoteIds = (remote.pages ?? []).map((p) => p.id);
  const order = mergeOrder(m, baseIds, localIds, remoteIds, new Set(merged.keys()));

  // Order conflict: both sides reordered the pages they have in common, differently
  if (baseIds) {
    const common = new Set(baseIds.filter((id) => l.has(id) && r.has(id)));
    const seq = (ids: string[]) => ids.filter((id) => common.has(id));
    const sb = seq(baseIds);
    const sl = seq(localIds);
    const sr = seq(remoteIds);
    if (!same(sl, sb) && !same(sr, sb) && !same(sl, sr)) {
      const [, loser] = m.side(localIds, remoteIds);
      m.conflicts.push({ unit: { kind: 'pageOrder' }, winner: m.prefer, kept: [...order], overwritten: [...loser] });
    }
  }
  return order.map((id) => merged.get(id)!);
}

// ============================================
// Images
// ============================================

function usedImageIds(doc: { cover?: Page; backCover?: Page; pages?: Page[]; masters?: MasterPage[] }): Set<string> {
  const ids = new Set<string>(masterImageIds(doc));
  for (const page of [doc.cover, doc.backCover, ...(doc.pages ?? [])]) {
    for (const c of page?.content ?? []) if (c.type === 'image' && c.imageId) ids.add(c.imageId);
  }
  return ids;
}

function mergeImages(m: Merger, base: Doc | null, local: Doc, remote: Doc, referenced: Set<string>): ProjectImage[] {
  const b = new Map((base?.images ?? []).map((i) => [i.id, i]));
  const l = new Map((local.images ?? []).map((i) => [i.id, i]));
  const r = new Map((remote.images ?? []).map((i) => [i.id, i]));
  const merged = new Map<string, ProjectImage>();
  for (const id of new Set([...l.keys(), ...r.keys()])) {
    const bi = b.get(id);
    const li = l.get(id);
    const ri = r.get(id);
    if (li && ri) {
      const hasBase = bi !== undefined;
      const metadata = m.pick({ kind: 'image', imageId: id, field: 'metadata' }, hasBase, bi?.metadata, li.metadata, ri.metadata)!;
      const group = m.pick({ kind: 'image', imageId: id, field: 'group' }, hasBase, bi?.group, li.group, ri.group);
      const used = li.used === ri.used ? li.used : referenced.has(id);
      const [winner] = m.side(li, ri);
      const image: ProjectImage = { ...plain(winner), metadata: plain(metadata), used };
      if (group === undefined) delete image.group;
      else image.group = group;
      // tray „Zum Einsetzen“: kept while either side has it and the merged pages don't use the
      // image. Marked although another page showed it (cover photo inside the book): follows the
      // side that changed the mark
      const [lp, rp] = referenced.has(id)
        ? [li.pending === true && li.used, ri.pending === true && ri.used]
        : [li.pending === true, ri.pending === true];
      const marked = lp === rp ? lp : hasBase ? (lp !== (bi.pending === true) ? lp : rp) : winner === li ? lp : rp;
      if (referenced.has(id) ? marked : lp || rp) image.pending = true;
      else delete image.pending;
      merged.set(id, image);
    } else {
      const only = (li ?? ri)!;
      // Deleted on the other side: drop only if unchanged here and not used by the merged pages
      if (!bi || !eq(only, bi) || referenced.has(id)) merged.set(id, plain(only));
    }
  }
  const order = mergeOrder(
    m,
    base ? (base.images ?? []).map((i) => i.id) : null,
    (local.images ?? []).map((i) => i.id),
    (remote.images ?? []).map((i) => i.id),
    new Set(merged.keys()),
  );
  return order.map((id) => merged.get(id)!);
}

// ============================================
// Own templates
// ============================================

/**
 * Copies of own page templates, per template id: changed on one side → take it, on both →
 * conflict. A copy deleted on one side and unchanged on the other is dropped unless a page of
 * the merged result uses it.
 */
function mergeTemplates(m: Merger, base: Doc | null, local: Doc, remote: Doc, used: Set<string>): PageTemplate[] {
  const b = new Map((base?.templates ?? []).map((t) => [t.id, t]));
  const l = new Map((local.templates ?? []).map((t) => [t.id, t]));
  const r = new Map((remote.templates ?? []).map((t) => [t.id, t]));
  const out: PageTemplate[] = [];
  for (const id of new Set([...l.keys(), ...r.keys()])) {
    const bt = b.get(id);
    const lt = l.get(id);
    const rt = r.get(id);
    if (lt && rt) {
      out.push(plain(m.pick({ kind: 'template', templateId: id }, bt !== undefined, bt, lt, rt)!));
    } else {
      const only = (lt ?? rt)!;
      if (!bt || !eq(only, bt) || used.has(id)) out.push(plain(only));
    }
  }
  return out;
}

// ============================================
// merge3
// ============================================

function laterDate(a: unknown, b: unknown): unknown {
  const ta = Date.parse(String(a));
  const tb = Date.parse(String(b));
  if (Number.isNaN(ta)) return b;
  if (Number.isNaN(tb)) return a;
  return tb > ta ? b : a;
}

/**
 * Three-way merge of two versions of a project with their common ancestor `base`
 * (`null` if unknown: every difference is then a conflict). See the module comment for the rules.
 */
export function merge3<T extends object = BookProject>(
  base: T | null,
  local: T,
  remote: T,
  options: MergeOptions = {},
): MergeResult<T> {
  const m = new Merger(options.prefer ?? 'local');
  const b = base ? plain(base as unknown as Doc) : null;
  const l = plain(local as unknown as Doc);
  const r = plain(remote as unknown as Doc);
  const [winner] = m.side(l, r);

  const merged: Doc = { ...winner };

  // Project fields
  const fieldKeys = new Set([...Object.keys(l), ...Object.keys(r), ...Object.keys(b ?? {})].filter((k) => !SPECIAL_KEYS.has(k)));
  for (const key of fieldKeys) {
    const value = m.pick({ kind: 'field', path: [key] }, b !== null, b?.[key], l[key], r[key]);
    if (value === undefined) delete merged[key];
    else merged[key] = value;
  }

  // Export settings per key
  if (l.exportSettings || r.exportSettings || b?.exportSettings) {
    const be = b?.exportSettings ?? {};
    const le = l.exportSettings ?? {};
    const re = r.exportSettings ?? {};
    const out: Json = {};
    for (const key of new Set([...Object.keys(le), ...Object.keys(re), ...Object.keys(be)])) {
      const value = m.pick({ kind: 'field', path: ['exportSettings', key] }, b !== null, be[key], le[key], re[key]);
      if (value !== undefined) out[key] = value;
    }
    if (Object.keys(out).length > 0 || l.exportSettings || r.exportSettings) merged.exportSettings = out;
    else delete merged.exportSettings;
  }

  // Pages
  const cover = mergeFixedPage(m, 'cover', b, l, r);
  if (cover) merged.cover = cover;
  else delete merged.cover;
  const backCover = mergeFixedPage(m, 'backCover', b, l, r);
  if (backCover) merged.backCover = backCover;
  else delete merged.backCover;
  if (l.pages || r.pages) merged.pages = mergeContentPages(m, b, l, r);

  // Images (after the pages: an image used by the merged pages is never dropped)
  if (l.images || r.images) merged.images = mergeImages(m, b, l, r, usedImageIds(merged));

  // Own templates (after the pages: a template the merged pages use is never dropped)
  if (l.templates || r.templates) {
    const used = new Set([merged.cover, merged.backCover, ...(merged.pages ?? [])].filter(Boolean).map((p) => p!.templateId));
    const templates = mergeTemplates(m, b, l, r, used);
    if (templates.length > 0) merged.templates = templates;
    else delete merged.templates;
  }

  merged.id = l.id;
  if (l.updatedAt !== undefined || r.updatedAt !== undefined) merged.updatedAt = laterDate(l.updatedAt, r.updatedAt) as string;

  // Images that a restored value would need but that are not in the result
  const mergedImages = new Set((merged.images ?? []).map((i) => i.id));
  const loserImages = new Map(((winner === l ? r : l).images ?? []).map((i) => [i.id, i]));
  for (const conflict of m.conflicts) {
    const needed = [...referencedIn(conflict.overwritten)].filter((id) => !mergedImages.has(id) && loserImages.has(id));
    if (needed.length > 0) conflict.images = needed.map((id) => plain(loserImages.get(id)!));
  }

  return { merged: merged as unknown as T, conflicts: m.conflicts };
}

/** Image ids referenced by a unit value (slot content or page) */
function referencedIn(value: unknown): Set<string> {
  const ids = new Set<string>();
  const visit = (v: unknown) => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach(visit);
    const o = v as Json;
    if (o.type === 'image' && typeof o.imageId === 'string') ids.add(o.imageId);
    // background of a master page
    if (typeof o.backgroundImageId === 'string') ids.add(o.backgroundImageId);
    if (Array.isArray(o.content)) o.content.forEach(visit);
  };
  visit(value);
  return ids;
}

// ============================================
// Restore
// ============================================

function findPage(doc: Doc, pageId: string): DocPage | undefined {
  if (doc.cover?.id === pageId) return doc.cover;
  if (doc.backCover?.id === pageId) return doc.backCover;
  return doc.pages?.find((p) => p.id === pageId);
}

/**
 * Put the overwritten value of a conflict back into a project (a later state of the merged one).
 * Returns the changed copy, or `null` if the unit no longer exists (page or image deleted since).
 */
export function applyMergeConflict<T extends object = BookProject>(project: T, conflict: MergeConflict): T | null {
  const doc = plain(project as unknown as Doc);
  const value = plain(conflict.overwritten);
  const unit = conflict.unit;
  switch (unit.kind) {
    case 'field': {
      let target: Json = doc;
      for (const key of unit.path.slice(0, -1)) {
        if (!target[key] || typeof target[key] !== 'object') target[key] = {};
        target = target[key] as Json;
      }
      const last = unit.path[unit.path.length - 1]!;
      if (value === undefined) delete target[last];
      else target[last] = value;
      break;
    }
    case 'pageTemplate': {
      const page = findPage(doc, unit.pageId);
      if (!page || typeof value !== 'string') return null;
      page.templateId = value;
      break;
    }
    case 'pageBackground': {
      const page = findPage(doc, unit.pageId);
      if (!page) return null;
      if (typeof value === 'string') page.background = value;
      else delete page.background;
      break;
    }
    case 'pageMaster': {
      const page = findPage(doc, unit.pageId);
      if (!page) return null;
      if (typeof value === 'string' || value === null) page.masterId = value;
      else delete page.masterId;
      break;
    }
    case 'slot': {
      const page = findPage(doc, unit.pageId);
      if (!page) return null;
      const index = page.content.findIndex((c) => c.slotId === unit.slotId);
      if (value === undefined) {
        if (index >= 0) page.content.splice(index, 1);
      } else if (index >= 0) page.content[index] = value as AnySlotContent;
      else page.content.push(value as AnySlotContent);
      break;
    }
    case 'pageOrder': {
      const pages = doc.pages ?? [];
      const wanted = (value as string[]).filter((id) => pages.some((p) => p.id === id));
      const slots = pages.map((p, i) => (wanted.includes(p.id) ? i : -1)).filter((i) => i >= 0);
      const byId = new Map(pages.map((p) => [p.id, p]));
      slots.forEach((slot, n) => {
        pages[slot] = byId.get(wanted[n]!)!;
      });
      break;
    }
    case 'image': {
      const image = doc.images?.find((i) => i.id === unit.imageId);
      if (!image) return null;
      if (unit.field === 'metadata') image.metadata = value as ProjectImage['metadata'];
      else if (value === undefined) delete image.group;
      else image.group = value as string;
      break;
    }
    case 'template': {
      const list = doc.templates ?? [];
      const at = list.findIndex((t) => t.id === unit.templateId);
      if (!value || typeof value !== 'object') {
        if (at >= 0) list.splice(at, 1);
      } else if (at >= 0) list[at] = value as PageTemplate;
      else list.push(value as PageTemplate);
      doc.templates = list;
      break;
    }
  }
  if (conflict.images?.length) {
    doc.images ??= [];
    for (const img of conflict.images) {
      if (!doc.images.some((i) => i.id === img.id)) doc.images.push(plain(img));
    }
  }
  return doc as unknown as T;
}
