// The project library: decisions and calculations several products share.
// A topic step references a library item in one of three ways:
//  - Use: the library's lines as they are;
//  - Extend: only the difference is kept (lines switched off, lines added or changed here), library changes flow through;
//  - Own: a copy that remembers where it came from ("copied from X v3").
// A reference follows the latest approved version, or stays on a fixed one until someone takes the new version.
// The reference's own definition is the worked-out result, so runs, maps and editors read it like any rule.
import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEdit, assertEditItem, assertNotWaiting, assertProjectAccess } from '../services/_access.js';
import { assertRuleChange } from '../services/edit-any.js';
import { assertNotFrozen, frozenAmong } from '../services/freeze.js';
import { generateSlug } from '../utils/slug.js';
import { DATES } from '../services/effective.js';
import { assertViewItem, mayPick, mayView, mayViewProducts } from '../services/view.js';
import { areaOf, can } from '../services/access.service.js';
import type { AuthUser } from '../middleware/auth.js';
import { isLiveContent, keepRef, liveVersionOf, refOfVersion, stable, writeLive } from '../services/live-version.js';
import { withoutDecisions } from './decision-cases.js';

// Two areas meet here. The library item is a shared rule; the step that uses it belongs to its product. Whoever changes the item
// needs the shared rules, whoever changes how a product uses it (use, extend, own, a line off, another version) needs that product.
// When an item is published the system refreshes every product that follows it (refreshUsers): that asks nobody's right again.
const log = async (projectId: string, user: AuthUser, action: string, ruleId: string, meta: any) => (await import('../services/governance.service.js')).audit(projectId, user, action, 'rule', ruleId, meta);

export type Mode = 'use' | 'extend' | 'own';
export type Diff = { off?: string[]; added?: { after: string | null; line: any; replaces?: string }[]; props?: Record<string, any> };
export type Ref = { itemId: string; mode: Mode; pin: 'latest' | number; version?: number; diff?: Diff; origins?: string[]; copiedFrom?: { id: string; name: string; version: number } };

const SHARABLE = new Set(['DECISION_TABLE', 'FORMULA']);
const linesKey = (type: string) => (String(type).toUpperCase() === 'FORMULA' ? 'lines' : 'rules');
const linesOf = (type: string, def: any): any[] => (Array.isArray(def?.[linesKey(type)]) ? def[linesKey(type)] : []);
const bare = (l: any) => { if (!l || typeof l !== 'object') return l; const { id, ...rest } = l; return rest; };
const same = (a: any, b: any) => JSON.stringify(bare(a)) === JSON.stringify(bare(b));
const hash = (x: any) => createHash('sha1').update(JSON.stringify(bare(x))).digest('hex').slice(0, 12);

/** A stable name for each line: a calculation line by its word, a decision line by its id or its content. */
export function keysOf(type: string, lines: any[]): string[] {
  const seen = new Map<string, number>();
  return lines.map(l => {
    const k = String(type).toUpperCase() === 'FORMULA' ? `n:${l?.name ?? ''}` : l?.id ? `i:${l.id}` : `h:${hash(l)}`;
    const n = seen.get(k) || 0; seen.set(k, n + 1);
    return n ? `${k}#${n}` : k;
  });
}

/** Library lines + the difference = the lines this product runs, each with where it came from. */
export function materialize(type: string, base: { definition: any; version: number }, diff: Diff | undefined, product: string) {
  const blines = linesOf(type, base.definition); const keys = keysOf(type, blines);
  const off = new Set(diff?.off || []); const added = diff?.added || [];
  const lines: any[] = []; const origins: string[] = [];
  const here = (a: { replaces?: string }) => `${product || 'This product'} ${a.replaces ? 'changed' : 'added'}`;
  const emit = (after: string | null) => added.filter(a => (a.after ?? null) === after).forEach(a => { lines.push(a.line); origins.push(here(a)); });
  emit(null);
  blines.forEach((l, i) => { if (!off.has(keys[i])) { lines.push(l); origins.push(`Library v${base.version}`); } emit(keys[i]); });
  // lines added after a library line that is not there any more go at the end
  const placed = new Set([null, ...keys]);
  added.filter(a => !placed.has(a.after ?? null)).forEach(a => { lines.push(a.line); origins.push(here(a)); });
  const props = Object.fromEntries(Object.entries(diff?.props || {}).filter(([k]) => k !== 'inputs' && k !== 'outputs'));
  return { definition: { ...(base.definition || {}), ...props, [linesKey(type)]: lines }, origins };
}

/** What a product changed against the library: lines switched off, lines added (after which library line), other settings. */
export function deriveDiff(type: string, baseDef: any, localDef: any): Diff {
  const b = linesOf(type, baseDef), l = linesOf(type, localDef);
  const bk = keysOf(type, b), lk = keysOf(type, l);
  const matched = new Set<string>(); const isMatch: boolean[] = [];
  l.forEach((line, i) => { const j = bk.indexOf(lk[i]); const ok = j >= 0 && !matched.has(bk[j]) && same(b[j], line); if (ok) matched.add(bk[j]); isMatch.push(ok); });
  const off = bk.filter(k => !matched.has(k));
  const added: NonNullable<Diff['added']> = []; let after: string | null = null;
  l.forEach((line, i) => {
    if (isMatch[i]) { after = lk[i]; return; }
    // the library line this one stands in for: same word (calculation), or the switched-off line in its place
    const sameName = bk.includes(lk[i]) && off.includes(lk[i]) ? lk[i] : undefined;
    const next = bk[(after === null ? -1 : bk.indexOf(after)) + 1];
    const replaces = sameName || (next && off.includes(next) && !added.some(a => a.replaces === next) ? next : undefined);
    added.push({ after, line, ...(replaces && { replaces }) });
  });
  const props: Record<string, any> = {};
  const none = (k: string, v: any) => ((DATES as readonly string[]).includes(k) && (v === undefined || v === '') ? null : v);   // a date taken out is null: the same as none in the library
  for (const k of Object.keys(localDef || {})) if (k !== linesKey(type) && k !== 'inputs' && k !== 'outputs' && JSON.stringify(none(k, localDef[k])) !== JSON.stringify(none(k, baseDef?.[k]))) props[k] = localDef[k];
  return { off, added, ...(Object.keys(props).length && { props }) };
}
const emptyDiff = (d?: Diff) => !d || (!(d.off || []).length && !(d.added || []).length && !Object.keys(d.props || {}).length);

/** The library item's definition at a version: latest approved, or a fixed one (a draft item with no approval yet runs its draft). */
export async function baseOf(item: { id: string; definition: any; version: number }, pin: 'latest' | number) {
  const v = pin === 'latest'
    ? await prisma.ruleVersion.findFirst({ where: { ruleId: item.id, status: 'PUBLISHED' as any }, orderBy: { version: 'desc' } })
    : await prisma.ruleVersion.findFirst({ where: { ruleId: item.id, version: Number(pin) } });
  return v ? { definition: v.definition as any, version: v.version, approved: String(v.status) === 'PUBLISHED' } : { definition: item.definition as any, version: item.version, approved: false };
}
/** The library item a reference names, only when it is in the rule's own organization. */
async function itemFor(itemId: string, projectId: string) {
  const item = await prisma.rule.findUnique({ where: { id: itemId } });
  return item && (await (await import('./scope.js')).sameOrganization(item.projectId, projectId)) ? item : null;
}
async function latestApproved(itemId: string) {
  return (await prisma.ruleVersion.findFirst({ where: { ruleId: itemId, status: 'PUBLISHED' as any }, orderBy: { version: 'desc' }, select: { version: true } }))?.version ?? null;
}
const refOf = (r: any): Ref | null => (r?.libraryRef && typeof r.libraryRef === 'object' && r.libraryRef.itemId ? (r.libraryRef as Ref) : null);
async function productOf(r: { topicId: string | null }) {
  const t = r.topicId ? await prisma.topic.findFirst({ where: { id: r.topicId }, select: { product: true, name: true } }) : null;
  return t?.product || t?.name || '';
}

/**
 * Work a reference out again from its library item (after the item is approved, the pin moves or the difference changes).
 * An approved library version goes live in the step at once. local = the product's own difference changed: that waits for approval.
 */
export async function refresh(ruleId: string, o: { local?: boolean } = {}) {
  const r = await prisma.rule.findUnique({ where: { id: ruleId } }); const ref = refOf(r);
  if (!r || !ref || ref.mode === 'own') return r;
  const item = await itemFor(ref.itemId, r.projectId); if (!item) return r;
  const base = await baseOf(item, ref.pin); const product = await productOf(r);
  const m = materialize(r.type, base, ref.mode === 'extend' ? ref.diff : undefined, product);
  const out = await prisma.rule.update({ where: { id: r.id }, data: { definition: m.definition, libraryRef: { ...ref, version: base.version, origins: m.origins } as any } });
  if (o.local || !base.approved) return out;
  if (out.status === 'PUBLISHED') await writeLive(out, { message: `Library ${item.name} v${base.version}`, userId: r.createdById });
  else await refreshLive(out, item);
  return prisma.rule.findUnique({ where: { id: r.id } });
}

/**
 * A draft is open on the step: what is live takes the approved library version and keeps the difference that was approved,
 * the draft stays a draft. It goes by the reference the live version was made from, not by the draft's: a live version
 * that was fixed to one library version, or is from before references were kept with versions, stays as it is.
 */
async function refreshLive(r: any, item: any) {
  const live = await liveVersionOf(r.id); const ref = refOfVersion(live) as Ref | null | undefined;
  if (!live || !ref || ref.itemId !== item.id || ref.mode === 'own' || ref.pin !== 'latest') return;
  const base = await baseOf(item, 'latest'); if (!base.approved || base.version === ref.version) return;
  await writeLive(r, { message: `Library ${item.name} v${base.version}`, userId: r.createdById, libraryRef: { ...ref, version: base.version },
    definition: materialize(r.type, base, ref.mode === 'extend' ? ref.diff : undefined, '').definition });
}

/** The reference that gives this definition: the difference against the library version it was made from. */
export async function refFor(type: string, ref: any, definition: any, projectId: string): Promise<any> {
  if (!ref?.itemId || ref.mode === 'own') return ref ?? null;
  const item = await itemFor(ref.itemId, projectId); if (!item) return ref;
  const base = await baseOf(item, ref.version ?? ref.pin); const diff = deriveDiff(type, base.definition, definition);
  return { ...ref, version: base.version, mode: emptyDiff(diff) ? 'use' : 'extend', diff, origins: materialize(type, base, diff, '').origins };
}
/** The reference to put back with a version's content (draft discarded, version restored). A version from before references
 *  were kept: the library version it is closest to, fixed there. Nobody knows what it followed, and following the latest
 *  would put a mix live that nobody approved; the step can be set to follow the latest again. */
export async function refOfContent(rule: any, version: any): Promise<any> {
  const kept = refOfVersion(version);
  if (kept !== undefined) return kept && refFor(rule.type, kept, version.definition, rule.projectId);
  const ref = refOf(rule); if (!ref || ref.mode === 'own') return rule.libraryRef ?? null;
  const versions = await prisma.ruleVersion.findMany({ where: { ruleId: ref.itemId, status: 'PUBLISHED' as any }, orderBy: { version: 'desc' } });
  let best: { version: number; n: number } | null = null;
  for (const v of versions) { const d = deriveDiff(rule.type, v.definition, version.definition); const n = (d.off?.length || 0) + (d.added?.length || 0) + Object.keys(d.props || {}).length;
    if (!best || n < best.n) best = { version: v.version, n }; }
  return best ? refFor(rule.type, { ...ref, pin: best.version, version: best.version }, version.definition, rule.projectId) : ref;
}


/** The product's own difference changed: a step that was live becomes a draft; its published version keeps running. */
async function asDraft(ruleId: string) {
  const r = await prisma.rule.findUnique({ where: { id: ruleId } }); if (!r || String(r.status) !== 'PUBLISHED') return;
  const live = await liveVersionOf(ruleId);
  await prisma.rule.update({ where: { id: ruleId }, data: { status: 'DRAFT', ...(live && { version: Math.max(r.version, live.version) + 1 }) } });
}

/** Another version of the library in a step is another answer for the callers of the product. Where changes need approval it waits like one. */
async function waitsWith(r: any, definition: any): Promise<boolean> {
  if (!(await (await import('../services/governance.service.js')).reviewRequired(r.projectId))) return false;
  const live = await liveVersionOf(r.id); return !!live && JSON.stringify(stable(live.definition)) !== JSON.stringify(stable(definition));
}
/** A step takes a version its product tried out on the cases. true = it waits for approval, callers keep what they have. */
export async function takeVersion(r: any, ref: any, definition: any): Promise<boolean> {
  const waits = await waitsWith(r, definition); if (waits) await asDraft(r.id);
  await prisma.rule.update({ where: { id: r.id }, data: { libraryRef: ref } });
  await refresh(r.id, { local: waits }); return waits;
}

/** Every reference that follows the latest approved version takes the item's new version. In a project that is frozen the steps stay on
 *  the version they have: an approval in another project does not change what it decides. In the item's own project whoever put the
 *  item live was asked. */
export async function refreshUsers(itemId: string) {
  const refs = await usersOf(itemId);
  const item = await prisma.rule.findUnique({ where: { id: itemId } });
  const frozen = await frozenAmong(refs.map(r => r.projectId).filter(p => p !== item?.projectId));
  for (const r of refs) {
    if (frozen.has(r.projectId)) continue;
    if (String(r.status) === 'ARCHIVED') continue;                              // out of use: it takes the newest version when it is published again
    if (refOf(r)!.mode !== 'own' && refOf(r)!.pin === 'latest') await refresh(r.id);
    else if (item && String(r.status) !== 'PUBLISHED') await refreshLive(r, item);   // the draft left the library, what is live follows it
  }
  return refs.length;
}
async function usersOf(itemId: string) {
  return prisma.rule.findMany({ where: { libraryRef: { path: ['itemId'], equals: itemId } } });
}

/** A product edited its referenced decision in the editor: keep only the difference (Use becomes Extend). */
export async function onLocalEdit(ruleId: string) {
  const r = await prisma.rule.findUnique({ where: { id: ruleId } }); const ref = refOf(r);
  if (!r || !ref || ref.mode === 'own') return;
  const item = await itemFor(ref.itemId, r.projectId); if (!item) return;
  const base = await baseOf(item, ref.pin);
  const diff = deriveDiff(r.type, base.definition, r.definition);
  const mode: Mode = emptyDiff(diff) ? 'use' : 'extend';
  await prisma.rule.update({ where: { id: r.id }, data: { libraryRef: { ...ref, mode, diff } as any } });
  await refresh(r.id, { local: true });
}

async function newSlug(projectId: string, name: string) {
  const base = generateSlug(name); let slug = base; let n = 1;
  const { nameInUse } = await import('./live-use.js');
  // nor a name by which a live product calls a rule of another project: this one would catch those calls
  while (await prisma.rule.findFirst({ where: { projectId, OR: [{ slug }, { alias: slug }] } }) || await nameInUse(projectId, 'rule', slug)) slug = `${base}-${++n}`;
  return slug;
}

/** Put a copy of a decision into the library. It is approved there only when it is live already where it came from (or the
 *  organization works without approval); a draft becomes a draft item, approved like any other library change. */
async function newItem(src: any, user: AuthUser) {
  const { reviewRequired } = await import('../services/governance.service.js');
  const approved = (await isLiveContent(src)) || !(await reviewRequired(src.projectId));
  const slug = await newSlug(src.projectId, `${src.name} library`);
  const item = await prisma.rule.create({ data: { projectId: src.projectId, name: src.name, slug, alias: slug, type: src.type, definition: src.definition || {}, ruleVariables: src.ruleVariables ?? undefined,
    description: src.description, library: true, status: approved ? 'PUBLISHED' : 'DRAFT', version: 1, createdById: user.userId } });
  if (approved) await writeLive(item, { message: `Moved to library from ${src.name}`, userId: user.userId });
  return item;
}
/** Point a rule at an item; what it holds beyond the item is kept as its difference. */
async function attach(ruleId: string, itemId: string) {
  const r = await prisma.rule.findUnique({ where: { id: ruleId } }); if (!r) return;
  await prisma.rule.update({ where: { id: ruleId }, data: { libraryRef: { itemId, mode: 'use', pin: 'latest' } as any } });
  await onLocalEdit(ruleId);
  await keepRef(ruleId, r.createdById);
}

/** Move to library: the first decision becomes the item; each one given switches to Use (or Extend when it differs). */
export async function moveToLibrary(data: { ruleIds: string[] }, user: AuthUser) {
  const rules = await prisma.rule.findMany({ where: { id: { in: data.ruleIds || [] } } });
  const ordered = (data.ruleIds || []).map(id => rules.find(r => r.id === id)).filter(Boolean) as any[];
  if (!ordered.length) throw new NotFoundError('Rule');
  for (const r of ordered) await assertRuleChange(r, user);
  for (const pid of new Set(ordered.map(r => r.projectId))) await assertEdit(pid, user, 'shared_rules');
  const out = await shareRules(ordered, user);
  await log(ordered[0].projectId, user, 'library.move', out.itemId, { name: out.name, rules: ordered.map(r => r.id) });
  return out;
}
/** The move itself, without the check: for a new scorecard, which its own area makes and shares in one go. */
export async function shareRules(ordered: any[], user: AuthUser) {
  const first = ordered[0];
  if (!SHARABLE.has(String(first.type))) throw new ValidationError('Only decision tables and calculations go in the library');
  if (ordered.some(r => r.type !== first.type || r.projectId !== first.projectId)) throw new ValidationError('Move rules of one kind from one project');
  if (ordered.some(r => r.library || (refOf(r) && refOf(r)!.mode !== 'own'))) throw new ValidationError('One of these is in the library already');
  const item = await newItem(first, user);
  for (const r of ordered) await attach(r.id, item.id);
  return { itemId: item.id, name: item.name, users: ordered.length };
}

/** Rename a library item; every step that uses it under the old name takes the new name too (no approval: lines do not change). */
export async function rename(itemId: string, data: { name?: string }, user: AuthUser) {
  const name = String(data?.name ?? '').trim();
  if (!name) throw new ValidationError('A library item needs a name');
  if (name.length > 120) throw new ValidationError('A name is at most 120 characters');
  const item = await prisma.rule.findFirst({ where: { id: itemId, library: true } }); if (!item) throw new NotFoundError('Library item');
  await assertEditItem('rule', item.id, user); await assertNotFrozen(item.projectId, user);
  const users = (await usersOf(item.id)).filter((r: any) => r.name === item.name);
  await prisma.$transaction([prisma.rule.update({ where: { id: item.id }, data: { name } }), ...users.map((r: any) => prisma.rule.update({ where: { id: r.id }, data: { name } }))]);
  if (name !== item.name) await log(item.projectId, user, 'library.rename', item.id, { name, from: item.name, to: name, renamed: users.length });
  return { id: item.id, name, renamed: users.length };
}

/** A step takes a library item: Use, Extend or Own. */
export async function reference(data: { topicId: string; stageId?: string; itemId: string; mode?: Mode; pin?: 'latest' | number }, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: data.topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  await assertEditItem('topic', t.id, user); await assertNotWaiting({ topicIds: [t.id] }); await assertNotFrozen(t.projectId, user);
  const item = await prisma.rule.findFirst({ where: { id: data.itemId, library: true, projectId: t.projectId } }); if (!item) throw new NotFoundError('Library item');
  const mode: Mode = data.mode === 'own' || data.mode === 'extend' ? data.mode : 'use';
  const pin = data.pin && data.pin !== 'latest' ? Number(data.pin) : 'latest';
  const base = await baseOf(item, pin);
  const slug = await newSlug(t.projectId, `${item.name} ${t.product || t.name}`); const live = await import('./product-live.js'); await live.keepLive(t.projectId, t.id);
  const ref: Ref = mode === 'own' ? { itemId: item.id, mode, pin, copiedFrom: { id: item.id, name: item.name, version: base.version } } : { itemId: item.id, mode, pin };
  const r = await prisma.rule.create({ data: { projectId: t.projectId, topicId: t.id, name: item.name, slug, alias: slug, type: item.type, definition: base.definition || {}, ruleVariables: item.ruleVariables ?? undefined,
    status: mode === 'own' ? 'DRAFT' : 'PUBLISHED', createdById: user.userId, libraryRef: ref as any } });
  if (mode !== 'own') await live.holdIn(t.id, r.id);                             // approved in the library, not in this product yet
  await refresh(r.id);
  if (data.stageId && Array.isArray(t.stages)) {
    const stages = (t.stages as any[]).map(s => (s?.id === data.stageId ? { ...s, items: [...(s.items || []), r.id] } : s));
    await prisma.topic.update({ where: { id: t.id }, data: { stages } });
  }
  await log(t.projectId, user, 'library.use', r.id, { name: item.name, item: item.id, product: t.product || t.name, mode, pin });
  return { id: r.id };
}

/** Change how a step uses its library item, or which version it follows. */
export async function setRef(ruleId: string, data: { mode?: Mode; pin?: 'latest' | number }, user: AuthUser) {
  const r = await prisma.rule.findUnique({ where: { id: ruleId } }); const ref = refOf(r);
  if (!r || !ref) throw new NotFoundError('Library reference');
  await assertRuleChange(r, user);
  const item = await itemFor(ref.itemId, r.projectId); if (!item) throw new NotFoundError('Library item');
  const next: Ref = { ...ref };
  if (data.pin !== undefined) next.pin = data.pin === 'latest' ? 'latest' : Number(data.pin);
  if (data.mode === 'own') { const base = await baseOf(item, ref.pin); Object.assign(next, { mode: 'own', copiedFrom: { id: item.id, name: item.name, version: ref.version ?? base.version } }); delete next.diff; delete next.origins; }
  else if (data.mode === 'use') { next.mode = 'use'; next.diff = {}; delete next.copiedFrom; }
  else if (data.mode === 'extend') {
    // from Own: what the copy holds beyond the library becomes the difference
    if (ref.mode === 'own') next.diff = deriveDiff(r.type, (await baseOf(item, next.pin)).definition, r.definition);
    next.mode = 'extend'; delete next.copiedFrom;
  }
  // other lines than the approved ones wait for approval; another approved library version does where the organization needs approval
  const base = await baseOf(item, next.pin); const lines = (x: Ref) => (x.mode === 'extend' ? x.diff : undefined);
  const local = next.mode !== 'own' && (!base.approved || JSON.stringify(materialize(r.type, base, lines(next), '').definition) !== JSON.stringify(materialize(r.type, base, lines(ref.mode === 'own' ? { ...ref, mode: 'extend', diff: deriveDiff(r.type, base.definition, r.definition) } : ref), '').definition)
    || await waitsWith(r, materialize(r.type, base, lines(next), await productOf(r)).definition));
  if (local) await asDraft(r.id);
  await prisma.rule.update({ where: { id: r.id }, data: { libraryRef: next as any } });
  await refresh(r.id, { local });
  if (!local) await keepRef(r.id, user.userId);
  await log(r.projectId, user, 'library.link', r.id, { name: r.name, from: { mode: ref.mode, pin: ref.pin }, to: { mode: next.mode, pin: next.pin } });
  return { ...(await info(r.id, user)), ...(local && { waits: true }) };
}

/** Switch one library line off (or on again) for this product. */
export async function toggleLine(ruleId: string, data: { key: string; off: boolean }, user: AuthUser) {
  const r = await prisma.rule.findUnique({ where: { id: ruleId } }); const ref = refOf(r);
  if (!r || !ref || ref.mode === 'own') throw new NotFoundError('Library reference');
  await assertRuleChange(r, user);
  const off = new Set(ref.diff?.off || []); if (data.off) off.add(data.key); else off.delete(data.key);
  const diff: Diff = { ...(ref.diff || {}), off: Array.from(off) };
  await asDraft(r.id);
  await prisma.rule.update({ where: { id: r.id }, data: { libraryRef: { ...ref, diff, mode: emptyDiff(diff) ? 'use' : 'extend' } as any } });
  await refresh(r.id, { local: true });
  await log(r.projectId, user, 'library.line', r.id, { name: r.name, line: data.key, off: !!data.off });
  return info(r.id, user);
}

/** A reference as the panel shows it: every line with where it came from, the library lines switched off, and for Own how far the copy is from the library. */
export async function info(ruleId: string, user: AuthUser) {
  const r = await prisma.rule.findUnique({ where: { id: ruleId } }); const ref = refOf(r);
  if (!r) throw new NotFoundError('Rule');
  await assertProjectAccess(r.projectId, user); await assertViewItem('rule', r.id, user);
  if (r.library) {
    const users = await usersOf(r.id); const latest = await latestApproved(r.id);
    return { kind: 'item', id: r.id, name: r.name, latest, draft: r.status !== 'PUBLISHED', ...(await usersSeen(users, latest, user)) };
  }
  if (!ref) return { kind: 'none' };
  const item = await itemFor(ref.itemId, r.projectId);
  if (!item) return { kind: 'missing', mode: ref.mode };
  const latest = await latestApproved(item.id);
  const versions = await prisma.ruleVersion.findMany({ where: { ruleId: item.id, status: 'PUBLISHED' as any }, orderBy: { version: 'desc' }, select: { version: true, createdAt: true, message: true } });
  const lines = linesOf(r.type, r.definition); const keys = keysOf(r.type, lines);
  const out: any = { kind: 'ref', itemId: item.id, item: item.name, mode: ref.mode, pin: ref.pin, version: ref.version ?? null, latest, versions, type: r.type, columns: { inputs: (r.definition as any)?.inputs || [], outputs: (r.definition as any)?.outputs || [] } };
  if (ref.mode === 'own') {
    const base = await baseOf(item, 'latest'); const d = deriveDiff(r.type, base.definition, r.definition);
    const bl = linesOf(r.type, base.definition); const bk = keysOf(r.type, bl);
    out.copiedFrom = ref.copiedFrom; out.differ = (d.off || []).length + (d.added || []).filter(a => !a.replaces).length;
    out.compare = { libraryVersion: base.version, onlyLibrary: (d.off || []).map(k => bl[bk.indexOf(k)]), onlyHere: (d.added || []).map(a => a.line) };
    out.lines = lines.map((l, i) => ({ key: keys[i], line: l, from: 'Own' }));
    return out;
  }
  // not kept with a version or a release: worked out again when it is missing
  const origins = ref.origins?.length === lines.length ? ref.origins
    : materialize(r.type, await baseOf(item, ref.version ?? ref.pin), ref.mode === 'extend' ? ref.diff : undefined, await productOf(r)).origins || [];
  out.lines = lines.map((l, i) => ({ key: keys[i], line: l, from: origins[i] || '', local: !/^Library/.test(origins[i] || '') }));
  const base = await baseOf(item, ref.pin); const bl = linesOf(r.type, base.definition); const bk = keysOf(r.type, bl);
  out.off = (ref.diff?.off || []).map(k => ({ key: k, line: bl[bk.indexOf(k)] })).filter(x => x.line);
  return out;
}
/** The steps that use an item, without the ones of products this person may not view: those are counted. */
async function usersSeen(users: any[], latest: number | null, user: AuthUser) {
  const may = await mayView('rule', users, user); const seen = users.filter(u => may(u.id));
  return { users: await describeUsers(seen, latest), usersHidden: users.length - seen.length };
}
async function describeUsers(users: any[], latest: number | null) {
  const topics = await prisma.topic.findMany({ where: { id: { in: users.map(u => u.topicId).filter(Boolean) as string[] } }, select: { id: true, name: true, product: true } });
  return users.map(u => { const ref = refOf(u)!; const t = topics.find(x => x.id === u.topicId);
    const d = ref.diff || {}; return { ruleId: u.id, topicId: u.topicId, topic: t?.name || '', product: t?.product || '', mode: ref.mode, pin: ref.pin, version: ref.version ?? null, behind: ref.pin !== 'latest' && latest != null && Number(ref.pin) < latest,
      changes: ref.mode === 'extend' ? { off: (d.off || []).length, added: (d.added || []).length } : null }; });
}

/** The project's library: each item with its version and the products that use it. */
export async function list(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  const items = await prisma.rule.findMany({ where: { projectId: p.id, library: true }, orderBy: { name: 'asc' } });
  const refs = await prisma.rule.findMany({ where: { projectId: p.id, libraryRef: { not: Prisma.AnyNull } } });
  // who builds products chooses from the whole library; an item they may not view is there by its name
  const [may, pick] = [await mayView('rule', items, user), await mayPick('rule', p.id, user)];
  const out: any[] = [];
  for (const it of items) {
    if (!may(it.id)) { if (pick) out.push({ id: it.id, name: it.name, type: it.type, version: it.version, latest: await latestApproved(it.id), status: String(it.status).toLowerCase(), canView: false }); continue; }
    const latest = await latestApproved(it.id);
    const users = refs.filter(r => refOf(r)?.itemId === it.id);
    out.push({ id: it.id, name: it.name, type: it.type, version: it.version, latest, status: String(it.status).toLowerCase(), reviewState: it.reviewState, lines: linesOf(it.type, it.definition).length, updatedAt: it.updatedAt, canView: true, ...(await usersSeen(users, latest, user)) });
  }
  return out;
}

// ---- Approval ripple: what a library change does to each product that uses it
export async function ripple(itemId: string, user: AuthUser) {
  const item = await prisma.rule.findFirst({ where: { id: itemId, library: true } }); if (!item) throw new NotFoundError('Library item');
  const p = await assertProjectAccess(item.projectId, user); await assertViewItem('rule', item.id, user);
  const latest = await latestApproved(item.id);
  const live = await baseOf(item, 'latest');
  const draft = { definition: item.definition as any, version: item.version };
  const changed = JSON.stringify(live.definition) !== JSON.stringify(draft.definition);
  const users = await usersOf(item.id);
  const topics = await prisma.topic.findMany({ where: { id: { in: users.map(u => u.topicId).filter(Boolean) as string[] } } });
  const { dryRunTopic } = await import('./testing.js');
  const { canOpen } = await import('./scope.js'); const { lookAt } = await import('./reach-out.js');
  const products: any[] = []; const left = new Set<string>();
  // whoever approves the item answers for what it does to every product; the others see the products they may view
  const { area, ...ctx } = await areaOf('rule', item.id); const decides = (await can(user, area, 'approve', ctx)).allowed || (await can(user, area, 'validate', ctx)).allowed;
  const may = decides ? () => true : await mayView('rule', users, user); const named = decides ? () => true : await mayViewProducts(p.id, user);
  for (const u of users) {
    if (!(await canOpen(u.projectId, user.userId))) { products.push({ ruleId: u.id, topicId: null, topic: '', product: 'A product you cannot open', mode: refOf(u)!.mode, pin: refOf(u)!.pin, affected: refOf(u)!.mode !== 'own' && refOf(u)!.pin === 'latest', why: 'In a project that is not open to you' }); continue; }
    if (!may(u.id)) { products.push({ ruleId: u.id, topicId: null, topic: '', product: 'A product you cannot view', mode: refOf(u)!.mode, pin: refOf(u)!.pin, affected: refOf(u)!.mode !== 'own' && refOf(u)!.pin === 'latest', why: 'Your team cannot view it' }); continue; }
    const ref = refOf(u)!; const t = topics.find(x => x.id === u.topicId);
    const row: any = { ruleId: u.id, topicId: u.topicId, topic: t?.name || '', product: t?.product || t?.name || '', mode: ref.mode, pin: ref.pin };
    if (ref.mode === 'own') { row.affected = false; row.why = `Own copy of v${ref.copiedFrom?.version ?? '?'}: not changed`; products.push(row); continue; }
    if (ref.pin !== 'latest') { row.affected = false; row.why = `Stays on v${ref.pin} until someone takes the new version`; products.push(row); continue; }
    row.affected = true;
    const next = materialize(u.type, draft, ref.mode === 'extend' ? ref.diff : undefined, row.product).definition;
    if (t) {
      const [before, after] = await lookAt('topic', t.id, t.projectId, user, left, async () => [await dryRunTopic(t.id, {}, user), await dryRunTopic(t.id, { [u.id]: next }, user)]);
      row.tests = { total: after.length, passBefore: before.filter(c => c.pass).length, pass: after.filter(c => c.pass).length };
      row.cases = after.map((c, i) => ({ name: c.name, pass: c.pass, wasPass: before[i]?.pass ?? null, changed: JSON.stringify(c.result) !== JSON.stringify(before[i]?.result), result: c.result, was: before[i]?.result, checks: c.checks }))
        .filter(c => c.changed || c.pass !== c.wasPass);
    }
    row.lines = { before: linesOf(u.type, u.definition).length, after: linesOf(u.type, next).length };
    products.push(row);
  }
  const using = new Set(products.map(x => x.product));
  const all = (await (await import('./product-settings.js')).productsOf(p.id)).filter(named);
  return { id: item.id, name: item.name, latest, draftVersion: item.version, changed, status: String(item.status).toLowerCase(), reviewState: item.reviewState,
    lines: { live: linesOf(item.type, live.definition).length, draft: linesOf(item.type, draft.definition).length },
    products, notChanged: all.filter(x => !using.has(x)), ...(left.size && { notPerformed: [...left] }) };
}

/** Take the newer version for a step pinned to an older one; the product's tests run first and must pass (unless forced). */
export async function takeNew(ruleId: string, data: { force?: boolean }, user: AuthUser) {
  const r = await prisma.rule.findUnique({ where: { id: ruleId } }); const ref = refOf(r);
  if (!r || !ref || ref.mode === 'own') throw new NotFoundError('Library reference');
  await assertRuleChange(r, user);
  const item = await itemFor(ref.itemId, r.projectId); if (!item) throw new NotFoundError('Library item');
  const latest = await latestApproved(item.id); if (latest == null) throw new ValidationError('The library item has no approved version');
  const base = await baseOf(item, latest);
  const next = materialize(r.type, base, ref.mode === 'extend' ? ref.diff : undefined, await productOf(r)).definition;
  const { dryRunTopic } = await import('./testing.js');
  const cases = r.topicId ? await dryRunTopic(r.topicId, { [r.id]: next }, user) : [];
  const failed = cases.filter(c => !c.pass);
  if (failed.length && !data.force) return { taken: false, version: latest, total: cases.length, failed: failed.map(c => ({ name: c.name, checks: c.checks })) };
  const waits = await takeVersion(r, { ...ref, pin: latest }, next);
  await log(r.projectId, user, 'library.take', r.id, { name: r.name, from: ref.pin, to: latest, failedCases: failed.length, ...(waits && { waits }) });
  if (r.topicId) await (await import('./testing.js')).runForTarget('topic', r.topicId, undefined, user.userId).catch(() => null);
  return { taken: true, waits, version: latest, total: cases.length, failed: failed.map(c => ({ name: c.name, checks: c.checks })) };
}

/** See the difference between the version a step is on and the newest one. */
export async function versionDiff(ruleId: string, user: AuthUser) {
  const r = await prisma.rule.findUnique({ where: { id: ruleId } }); const ref = refOf(r);
  if (!r || !ref) throw new NotFoundError('Library reference');
  await assertProjectAccess(r.projectId, user); await assertViewItem('rule', r.id, user);
  const item = await itemFor(ref.itemId, r.projectId); if (!item) throw new NotFoundError('Library item');
  const latest = await latestApproved(item.id);
  const from = await baseOf(item, ref.pin === 'latest' ? (ref.version ?? 'latest') : ref.pin); const to = await baseOf(item, 'latest');
  const d = deriveDiff(r.type, from.definition, to.definition);
  const fl = linesOf(r.type, from.definition); const fk = keysOf(r.type, fl);
  return { item: item.name, from: from.version, to: latest, type: r.type, columns: { inputs: (to.definition as any)?.inputs || [], outputs: (to.definition as any)?.outputs || [] },
    removed: (d.off || []).map(k => fl[fk.indexOf(k)]).filter(Boolean), added: (d.added || []).map(a => a.line) };
}

/** Home "Needs you": steps on a fixed version while a newer approved one exists. */
export async function behind(projectIds: string[]) {
  const refs = await prisma.rule.findMany({ where: { projectId: { in: projectIds }, libraryRef: { not: Prisma.AnyNull } }, select: { id: true, name: true, topicId: true, projectId: true, libraryRef: true } });
  const pinned = refs.filter(r => { const x = refOf(r); return x && x.mode !== 'own' && x.pin !== 'latest'; });
  if (!pinned.length) return [];
  const topics = await prisma.topic.findMany({ where: { id: { in: pinned.map(r => r.topicId).filter(Boolean) as string[] } }, select: { id: true, name: true, product: true } });
  const out: any[] = [];
  for (const r of pinned) {
    const x = refOf(r)!; const latest = await latestApproved(x.itemId);
    if (latest != null && latest > Number(x.pin)) { const t = topics.find(y => y.id === r.topicId); out.push({ ruleId: r.id, name: r.name, topicId: r.topicId, projectId: r.projectId, topic: t?.name, product: t?.product, pin: x.pin, latest }); }
  }
  return out;
}

// ---- Helpers: lines two products both hold → Move to library; same line but one number → Make it a setting
const NUM = /-?\d+(?:\.\d+)?/g;
const shape = (s: string) => s.replace(NUM, '#');
function fieldsOf(type: string, line: any): { field: string; text: string }[] {
  if (String(type).toUpperCase() === 'FORMULA') return [{ field: 'expr', text: String(line?.expr ?? '') }];
  return [...(line?.inputs || []).map((c: any, i: number) => ({ field: `inputs.${i}`, text: typeof c === 'string' ? c : JSON.stringify(c ?? '') })),
    ...(line?.outputs || []).map((c: any, i: number) => ({ field: `outputs.${i}`, text: typeof c === 'string' ? c : JSON.stringify(c ?? '') }))];
}
export async function duplicates(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  const topics = await prisma.topic.findMany({ where: { projectId: p.id, deletedAt: null, product: { not: null } }, select: { id: true, name: true, product: true } });
  const all = await prisma.rule.findMany({ where: { projectId: p.id, topicId: { in: topics.map(t => t.id) }, library: false, type: { in: ['DECISION_TABLE', 'FORMULA'] as any } } });
  const may = await mayView('rule', all, user); const rules = all.filter(r => may(r.id) && (!refOf(r) || refOf(r)!.mode === 'own'));
  const prod = (r: any) => topics.find(t => t.id === r.topicId)?.product || '';
  const moves: any[] = []; const settings: any[] = [];
  for (let i = 0; i < rules.length; i++) for (let j = i + 1; j < rules.length; j++) {
    const a = rules[i], b = rules[j];
    if (a.type !== b.type || prod(a) === prod(b)) continue;
    const la = linesOf(a.type, a.definition), lb = linesOf(b.type, b.definition);
    if (!la.length || !lb.length) continue;
    const sa = la.map(l => JSON.stringify(bare(l))); const sb = new Set(lb.map(l => JSON.stringify(bare(l))));
    const equal = sa.filter(x => sb.has(x)).length;
    if (equal >= 2 || (equal >= 1 && equal >= Math.min(la.length, lb.length) / 2)) moves.push({ a: { ruleId: a.id, name: a.name, product: prod(a), topicId: a.topicId }, b: { ruleId: b.id, name: b.name, product: prod(b), topicId: b.topicId }, equal, of: Math.max(la.length, lb.length) });
    // a line that differs only in one number
    la.forEach((x, ia) => lb.forEach((y, ib) => {
      if (JSON.stringify(bare(x)) === JSON.stringify(bare(y))) return;
      const fx = fieldsOf(a.type, x), fy = fieldsOf(b.type, y);
      if (fx.length !== fy.length || fx.some((f, k) => shape(f.text) !== shape(fy[k].text))) return;
      // names must match too (a calculation line's word)
      if (a.type === 'FORMULA' && x?.name !== y?.name) return;
      const k = fx.findIndex((f, n) => f.text !== fy[n].text); if (k < 0) return;
      const nx = Array.from(fx[k].text.matchAll(NUM)), ny = Array.from(fy[k].text.matchAll(NUM));
      const m = nx.findIndex((n, q) => n[0] !== ny[q]?.[0]); if (m < 0) return;
      if (settings.length < 40) settings.push({ field: fx[k].field, label: a.type === 'FORMULA' ? String(x?.name || '') : '',
        a: { ruleId: a.id, name: a.name, product: prod(a), line: ia, from: nx[m].index, to: nx[m].index! + nx[m][0].length, value: Number(nx[m][0]), text: fx[k].text },
        b: { ruleId: b.id, name: b.name, product: prod(b), line: ib, from: ny[m].index, to: ny[m].index! + ny[m][0].length, value: Number(ny[m][0]), text: fy[k].text } });
    }));
  }
  return { moves, settings };
}

// ---- New product from <product>: each step Use / Extend / Own; settings and test cases copied
export async function newProduct(data: { topicId: string; product: string; name?: string; modes?: Record<string, Mode>; copyCases?: boolean }, user: AuthUser) {
  const src = await prisma.topic.findFirst({ where: { id: data.topicId, deletedAt: null } }); if (!src) throw new NotFoundError('Product');
  const product = String(data.product || '').trim(); if (!product) throw new ValidationError('Name the new product');
  await assertEdit(src.projectId, user, 'products', { product }); await assertNotFrozen(src.projectId, user); await assertViewItem('topic', src.id, user);   // the new product shows what is in the first
  if (await prisma.topic.findFirst({ where: { projectId: src.projectId, deletedAt: null, product, name: data.name?.trim() || src.name } })) throw new ValidationError(`${product} already has a product named ${data.name?.trim() || src.name}`);
  const rules = await prisma.rule.findMany({ where: { topicId: src.id } });
  // a rule both products will share and that is not in the library yet moves there first: that changes the source product and
  // the shared rules, so both are asked before anything is made
  const toShare = rules.filter(r => ((data.modes?.[r.id] as Mode) || 'use') !== 'own' && SHARABLE.has(String(r.type)) && (!refOf(r) || refOf(r)!.mode === 'own'));
  if (toShare.length) { for (const r of toShare) await assertRuleChange(r, user); await assertEdit(src.projectId, user, 'shared_rules'); }
  await (await import('./product-live.js')).keepLive(src.projectId);             // its settings and shared rules change below: what callers get now is kept first
  const settingsOf = (s: any) => { if (!s?.gateway) return s ?? undefined; const { aliases: _old, ...gateway } = s.gateway; return { ...s, gateway }; };   // the addresses the source had before stay with it
  const t = await prisma.topic.create({ data: { projectId: src.projectId, name: data.name?.trim() || src.name, description: src.description, goal: src.goal, shape: src.shape, product, settings: settingsOf(src.settings), createdById: user.userId } });
  const map = new Map<string, string>();
  for (const r of rules) {
    const mode: Mode = (data.modes?.[r.id] as Mode) || 'use';
    let ref = refOf(r);
    if (mode !== 'own' && SHARABLE.has(String(r.type)) && (!ref || ref.mode === 'own')) {
      // not shared yet: the source moves to the library first, then both use it
      const item = await newItem(r, user); await attach(r.id, item.id); ref = refOf(await prisma.rule.findUnique({ where: { id: r.id } }));
    }
    const slug = await newSlug(src.projectId, `${r.name} ${product}`);
    if (mode === 'own' || !ref || !SHARABLE.has(String(r.type))) {
      const c = await prisma.rule.create({ data: { projectId: src.projectId, topicId: t.id, name: r.name, slug, alias: slug, type: r.type, definition: r.definition || {}, ruleVariables: r.ruleVariables ?? undefined, createdById: user.userId, status: 'DRAFT',
        ...(ref && { libraryRef: { itemId: ref.itemId, mode: 'own', pin: ref.pin, copiedFrom: { id: ref.itemId, name: r.name, version: ref.version ?? 1 } } as any }) } });
      map.set(r.id, c.id);
    } else {
      const c = await prisma.rule.create({ data: { projectId: src.projectId, topicId: t.id, name: r.name, slug, alias: slug, type: r.type, definition: r.definition || {}, ruleVariables: r.ruleVariables ?? undefined, createdById: user.userId,
        // the source's own lines come along; when they were never approved there, they are not approved here either
        status: mode === 'extend' && !(await isLiveContent(r)) ? 'DRAFT' : 'PUBLISHED',
        libraryRef: { itemId: ref.itemId, mode, pin: ref.pin, diff: mode === 'extend' ? ref.diff || {} : {} } as any } });
      await refresh(c.id); map.set(r.id, c.id);
    }
  }
  const stages = (Array.isArray(src.stages) ? (src.stages as any[]) : []).map(s => ({ ...s, id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, items: (s.items || []).map((i: string) => map.get(i)).filter(Boolean) }));
  if (stages.length) await prisma.topic.update({ where: { id: t.id }, data: { stages } });
  const settings = src.product ? await (await import('./product-settings.js')).copyColumn(src.projectId, src.product, product) : 0;
  let cases = 0;
  if (data.copyCases !== false) {
    const cs = withoutDecisions(await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: src.id } }));   // a recorded decision is read by who may see the decisions of its own product
    for (const c of cs) { await prisma.testCase.create({ data: { projectId: c.projectId, name: c.name, targetType: 'topic', targetId: t.id, input: c.input ?? {}, expectations: c.expectations ?? undefined, expected: c.expected ?? undefined } }); cases++; }
  }
  await (await import('../services/governance.service.js')).audit(src.projectId, user, 'product.create', 'topic', t.id, { name: t.name, product, from: src.product || src.name, decisions: map.size, shared: toShare.map(r => r.name), settings, cases });
  return { id: t.id, decisions: map.size, settings, cases };
}
