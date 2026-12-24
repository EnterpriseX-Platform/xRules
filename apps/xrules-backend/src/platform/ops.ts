// Release & governance: config bundles (export / import with a preview), release snapshots, compare, rollback,
// live parameters and the CI endpoints (validate, test, promote).
//
// A bundle holds every object of a project keyed by a stable name (word term, value set name, reason code, setting
// name, topic name, rule / flow / API slug), never by database id, so it reads the same in every environment and in Git.
import JSZip from 'jszip';
import YAML from 'yaml';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { AppError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assertScriptLanguage } from '../services/script-language.js';
import { assertDates } from '../services/effective.js';
import { assertProjectAccess, assertView } from '../services/_access.js';
import { assertProjectReleaser, assertReleaseMove, needsApproval as moveWaits, pathOf, place, placeOf } from './promotion.js';
import type { AuthUser } from '../middleware/auth.js';
import { currentEnvironment } from '../modules/index.js';
import { localStamp } from '../utils/stamp';
import { noteOf, said } from './move-notes.js';
import { servingEnvironment } from './serving-env.js';
import { carryOutDue, dueInOrder, markWaiting } from './due-changes.js';
import { parseWhen } from '../utils/when.js';
import { withoutDecisions } from './decision-cases.js';
import { assertNotFrozen, frozenChange, frozenRollback } from '../services/freeze.js';

export const KINDS = ['words', 'valueSets', 'reasonCodes', 'productSettings', 'topics', 'rules', 'flows', 'apis', 'testCases', 'connections'] as const;
export type Kind = typeof KINDS[number];
/** parts a deployment can carry on its own; a kind name works too */
export const PARTS: Record<string, Kind[]> = {
  decisions: ['topics', 'rules', 'productSettings'],
  data: ['words', 'valueSets', 'reasonCodes'],
  integration: ['flows', 'apis', 'connections'],
  testing: ['testCases'],
};
export interface Bundle {
  format: 'xrules-bundle'; version: 1; exportedAt: string;
  source: { projectId: string; project: string; environment: string; release?: string | null; product?: string | null };
  parts: Partial<Record<Kind, any[]>>;
  leftOut?: number;                                                            // one product: the shared rules the person who exported may not view
  /** rules and flows nobody had approved when the release was made: it does not hold them */
  notApproved?: { kind: Kind; key: string; name: string }[];
  /** values that differ per environment (each environment's overrides), so an import can map them; optional */
  envValues?: { environment: string; values: Record<string, any> }[];
}

const kindsFor = (parts?: string | string[] | null): Kind[] => {
  const list = (Array.isArray(parts) ? parts : String(parts || '').split(',')).map(s => s.trim()).filter(Boolean);
  if (!list.length) return [...KINDS];
  const out = new Set<Kind>();
  for (const p of list) { if (PARTS[p]) PARTS[p].forEach(k => out.add(k)); else if ((KINDS as readonly string[]).includes(p)) out.add(p as Kind); else throw new ValidationError(`Unknown part "${p}": use ${[...Object.keys(PARTS), ...KINDS].join(', ')}`); }
  return KINDS.filter(k => out.has(k));
};
const strip = (o: any) => JSON.parse(JSON.stringify(o ?? null));
/** Topic names repeat across products: the key is the name, then "name · product", then a number. */
export function topicKeys(topics: { id: string; name: string; product: string | null }[]) {
  const out = new Map<string, string>(); const used = new Set<string>();
  const count = (n: string) => topics.filter(t => t.name === n).length;
  for (const t of topics) {
    let k = count(t.name) > 1 && t.product ? `${t.name} · ${t.product}` : t.name;
    for (let i = 2; used.has(k); i++) k = `${t.name}${t.product ? ` · ${t.product}` : ''} #${i}`;
    used.add(k); out.set(t.id, k);
  }
  return out;
}
const uniqueKeys = (items: any[]) => { const seen = new Map<string, number>(); for (const it of items) { const n = (seen.get(it.key) || 0) + 1; seen.set(it.key, n); if (n > 1) it.key = `${it.key} #${n}`; } return items; };

// ---------------------------------------------------------------------------------------------- build
/** approved: what a release holds. Each rule and flow as it was last approved, never a draft that happens to be open;
 *  one that was never approved is left out (without approval in the organization it goes in as it is). */
async function build(projectId: string, opts: { product?: string | null; kinds?: Kind[]; approved?: boolean } = {}) {
  const kinds = opts.kinds || [...KINDS];
  const want = (k: Kind) => kinds.includes(k);
  const stamps = new Map<string, Date>();
  const stamp = (k: Kind, key: string, d: Date) => stamps.set(`${k}:${key}`, d);
  const parts: Bundle['parts'] = {};
  const product = opts.product || null;

  const topicsAll = await prisma.topic.findMany({ where: { projectId, deletedAt: null }, orderBy: { createdAt: 'asc' } });
  const topics = product ? topicsAll.filter(t => t.product === product) : topicsAll;
  const topicName = topicKeys(topicsAll);
  const topicIds = new Set(topics.map(t => t.id));
  let rulesAll = await prisma.rule.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } });
  let flowsAll = await prisma.flow.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } });
  let notApproved: { kind: Kind; key: string; name: string }[] = [];
  if (opts.approved) ({ rules: rulesAll, flows: flowsAll, notApproved } = await approvedOnly(projectId, rulesAll, flowsAll));
  const rules = product ? rulesAll.filter(r => r.library || (r.topicId && topicIds.has(r.topicId))) : rulesAll;
  const flows = product ? flowsAll.filter(f => f.topicId && topicIds.has(f.topicId)) : flowsAll;
  const ruleSlug = new Map(rulesAll.map(r => [r.id, r.slug])); const flowSlug = new Map(flowsAll.map(f => [f.id, f.slug]));

  if (want('valueSets')) parts.valueSets = (await prisma.valueSet.findMany({ where: { projectId, deletedAt: null }, orderBy: { name: 'asc' } }))
    .map(v => { stamp('valueSets', v.name, v.updatedAt); return { key: v.name, columns: v.columns, rows: v.rows, groups: v.groups }; });
  const sets = new Map((await prisma.valueSet.findMany({ where: { projectId } })).map(v => [v.id, v.name]));
  if (want('words')) parts.words = (await prisma.vocabularyTerm.findMany({ where: { projectId, deletedAt: null }, orderBy: { term: 'asc' } }))
    .map(w => { stamp('words', w.term, w.updatedAt); return { key: w.term, path: w.path, type: w.type, values: w.values, description: w.description, unit: w.unit, valueSet: w.valueSetId ? sets.get(w.valueSetId) || null : null, aggregate: w.aggregate }; });
  if (want('reasonCodes')) parts.reasonCodes = (await prisma.reasonCode.findMany({ where: { projectId, deletedAt: null }, orderBy: { code: 'asc' } }))
    .map(c => { stamp('reasonCodes', c.code, c.updatedAt); return { key: c.code, text: c.text, outcome: c.outcome, result: c.result, priority: c.priority }; });
  if (want('productSettings')) parts.productSettings = (await prisma.productSetting.findMany({ where: { projectId, deletedAt: null }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] }))
    .map(s => { stamp('productSettings', s.name, s.updatedAt); const v: any = s.values || {}; return { key: s.name, tunable: !!(s as any).tunable, values: product ? (product in v ? { [product]: v[product] } : {}) : v }; });
  if (want('topics')) parts.topics = topics.map(t => { const k = topicName.get(t.id)!; stamp('topics', k, t.updatedAt); return { key: k, name: t.name, description: t.description, goal: t.goal, shape: t.shape, stages: t.stages, product: t.product, settings: t.settings }; });
  if (want('rules')) parts.rules = rules.map(r => { stamp('rules', r.slug, r.updatedAt); return {
    key: r.slug, name: r.name, alias: r.alias, description: r.description, type: r.type, topic: r.topicId ? topicName.get(r.topicId) || null : null,
    library: r.library, libraryRef: r.libraryRef, definition: r.definition, ruleVariables: r.ruleVariables, inputSchema: r.inputSchema, outputSchema: r.outputSchema, tags: r.tags, status: r.status, version: r.version }; });
  if (want('flows')) parts.flows = flows.map(f => { stamp('flows', f.slug, f.updatedAt); return {
    key: f.slug, name: f.name, kind: f.kind, description: f.description, topic: f.topicId ? topicName.get(f.topicId) || null : null,
    graph: f.graph, inputSchema: f.inputSchema, outputSchema: f.outputSchema, schedule: f.schedule, status: f.status, version: f.version }; });
  if (want('apis') && !product) parts.apis = (await prisma.apiSpec.findMany({ where: { projectId }, include: { operations: true }, orderBy: { name: 'asc' } }))
    .map(s => { stamp('apis', s.slug, s.updatedAt); return { key: s.slug, name: s.name, basePath: s.basePath, version: s.version, description: s.description, status: s.status,
      operations: s.operations.sort((a, b) => `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`)).map(o => ({ method: o.method, path: o.path, summary: o.summary, requestSchema: o.requestSchema, responseSchema: o.responseSchema, flow: flowSlug.get(o.flowId) || null })) }; });
  if (want('testCases')) {
    const cases = withoutDecisions(await prisma.testCase.findMany({ where: { projectId, deletedAt: null }, orderBy: { name: 'asc' } }));   // the request of an applicant stays in this installation
    parts.testCases = cases.map(c => {
      const target = c.targetType === 'topic' ? topicName.get(c.targetId || '') : c.targetType === 'rule' ? ruleSlug.get(c.targetId || c.ruleId || '') : c.targetType === 'decision_flow' ? flowSlug.get(c.targetId || '') : c.targetId;
      return { c, target };
    }).filter(({ c, target }) => target && (!product || (c.targetType === 'topic' ? topics.some(t => topicName.get(t.id) === target) : c.targetType === 'rule' ? rules.some(r => r.slug === target) : flows.some(f => f.slug === target))))
      .map(({ c, target }) => { const key = `${c.targetType}/${target}/${c.name}`; return { _at: c.updatedAt, key, targetType: c.targetType, target, name: c.name, input: c.input, expectations: c.expectations ?? (c.expected ? [{ kind: 'equals', path: '$', value: c.expected }] : []) }; });
  }
  if (parts.testCases) { uniqueKeys(parts.testCases); for (const c of parts.testCases as any[]) { stamp('testCases', c.key, c._at); delete c._at; } }
  // connections travel without secrets: each environment keeps its own host, user and password
  if (want('connections') && !product) parts.connections = (await prisma.connection.findMany({ where: { projectId }, orderBy: { slug: 'asc' } }))
    .map(c => { stamp('connections', c.slug, c.updatedAt); return { key: c.slug, name: c.name, type: c.type }; });
  for (const k of Object.keys(parts) as Kind[]) parts[k] = strip(parts[k]);
  return { parts, stamps, notApproved };
}

async function approvedOnly<R extends any[], F extends any[]>(projectId: string, rules: R, flows: F): Promise<{ rules: R; flows: F; notApproved: { kind: Kind; key: string; name: string }[] }> {
  const { reviewRequired } = await import('../services/governance.service.js'); const required = await reviewRequired(projectId);
  const { contentOf, refOfVersion } = await import('../services/live-version.js');
  const rv = await prisma.ruleVersion.findMany({ where: { rule: { projectId }, status: 'PUBLISHED' }, orderBy: { version: 'asc' },
    select: { ruleId: true, version: true, definition: true, inputSchema: true, outputSchema: true, ruleVariables: true, changeStats: true } });   // not what they read: that can be large
  const fv = await prisma.flowVersion.findMany({ where: { flow: { projectId }, status: 'PUBLISHED' }, orderBy: { version: 'asc' } });
  const ruleLive = new Map(rv.map(v => [v.ruleId, v])); const flowLive = new Map(fv.map(v => [v.flowId, v]));   // the last one of each wins: the highest
  const notApproved: { kind: Kind; key: string; name: string }[] = [];
  const out = (kind: Kind, x: any) => { if (!required) return [x]; notApproved.push({ kind, key: x.slug, name: x.name }); return []; };
  const inUse = (x: any) => String(x.status) !== 'ARCHIVED';                 // an archived rule runs nowhere
  return { notApproved,
    rules: rules.filter(inUse).flatMap(r => { const v = ruleLive.get(r.id); if (!v) return out('rules', r);
      const ref = refOfVersion(v); return [{ ...r, ...contentOf(v), version: v.version, status: 'PUBLISHED', ...(ref !== undefined && { libraryRef: ref }) }]; }) as R,
    flows: flows.filter(inUse).flatMap(f => { const v = flowLive.get(f.id); if (!v) return out('flows', f);
      return [{ ...f, graph: v.graph, inputSchema: v.inputSchema, outputSchema: v.outputSchema, version: v.version, status: 'PUBLISHED' }]; }) as F,
  };
}

const mayExport = async (projectId: string, user: AuthUser, product?: string | null) =>
  (await import('../services/access.service.js')).assertCapable(user, 'export_data', { projectId, product: product || undefined });

/** What this person may not view: taken out of the parts, and named by kind (a product value counts as one). `shared` = the hidden shared rules, by key. */
async function seenParts(projectId: string, parts: Bundle['parts'], user: AuthUser): Promise<{ parts: Bundle['parts']; hidden: { kind: Kind; item: any }[]; shared: Set<string> }> {
  const { hiddenIn, mayViewProducts } = await import('../services/view.js');
  const [rules, flows, topics, connections] = await Promise.all((['rule', 'flow', 'topic', 'connection'] as const).map(async k => new Set(await hiddenIn(k, [projectId], user))));
  const slugs = async (rows: () => Promise<{ id: string; slug: string }[]>, ids: Set<string>) => new Set(ids.size ? (await rows()).filter(x => ids.has(x.id)).map(x => x.slug) : []);
  const of = { where: { projectId }, select: { id: true, slug: true } } as const;
  const names = topicKeys(await prisma.topic.findMany({ where: { projectId, deletedAt: null }, orderBy: { createdAt: 'asc' } }));
  const closed = rules.size ? (await prisma.rule.findMany({ where: { projectId }, select: { id: true, slug: true, library: true, topicId: true } })).filter(r => rules.has(r.id)) : [];
  const gone: Partial<Record<Kind, Set<string>>> = { rules: new Set(closed.map(r => r.slug)), flows: await slugs(() => prisma.flow.findMany(of), flows),
    connections: await slugs(() => prisma.connection.findMany(of), connections), topics: new Set([...topics].map(id => names.get(id)!).filter(Boolean)) };
  const target: Record<string, Set<string>> = { topic: gone.topics!, rule: gone.rules!, decision_flow: gone.flows! };
  const hidden: { kind: Kind; item: any }[] = []; const out: Bundle['parts'] = {}; const keep = (kind: Kind, item: any, seen: boolean) => { if (!seen) hidden.push({ kind, item }); return seen; };
  for (const k of Object.keys(parts) as Kind[]) out[k] = parts[k]!.filter(x => keep(k, x, !(k === 'testCases' ? target[x.targetType]?.has(x.target) : gone[k]?.has(x.key))));
  if (out.productSettings) { const may = await mayViewProducts(projectId, user); out.productSettings = out.productSettings.map(s => ({ ...s, values: Object.fromEntries(Object.entries(s.values || {}).filter(([k]) => keep('productSettings', s, may(k)))) })); }
  return { parts: out, hidden, shared: new Set(closed.filter(r => r.library && !names.has(r.topicId || '')).map(r => r.slug)) };
}

/**
 * A file of the whole project is complete or not made at all: who may not view everything in it is told what to ask for. The file of one
 * product may do without shared rules the person cannot view and their test cases (it says how many rules, and so does the import), never
 * without a part of the product.
 */
export async function exportBundle(q: { projectId?: string; product?: string; releaseId?: string; parts?: string }, user: AuthUser): Promise<Bundle> {
  if (q.releaseId) {
    const rel = await prisma.release.findUnique({ where: { id: q.releaseId } }); if (!rel) throw new NotFoundError('Release');
    await assertView(rel.projectId, user, 'release'); await mayExport(rel.projectId, user, (rel.manifest as any)?.bundle?.source?.product);
    const b = (rel.manifest as any)?.bundle as Bundle | undefined;
    if (!b) throw new ValidationError(`Release ${rel.name} was made before releases held a full snapshot: it lists versions only`);
    const kinds = kindsFor(q.parts);
    return { ...b, parts: Object.fromEntries(kinds.filter(k => b.parts[k]).map(k => [k, b.parts[k]])) as any };
  }
  const p = await assertProjectAccess(String(q.projectId), user); await mayExport(p.id, user, q.product);
  const { parts, hidden, shared } = await seenParts(p.id, (await build(p.id, { product: q.product || null, kinds: kindsFor(q.parts) })).parts, user);
  const sharedOf = (h: { kind: Kind; item: any }): string | null => { const key = h.kind === 'rules' ? h.item.key : h.kind === 'testCases' && h.item.targetType === 'rule' ? h.item.target : null; return q.product && shared.has(key) ? key : null; };
  const needed = hidden.filter(h => !sharedOf(h)); const leftOut = new Set(hidden.map(sharedOf)).size;
  if (needed.length) throw new ForbiddenError(`Nothing was exported: the file would not be complete, as your team cannot view everything in ${q.product || 'this project'} (${KINDS.map(k => [KIND_NAME[k], needed.filter(h => h.kind === k).length] as const).filter(([, n]) => n).map(([k, n]) => `${k}: ${n}`).join(', ')}). Ask an administrator for the View right on them, or export ${q.product ? 'a release' : 'a release or one product you can view'}`);
  return { format: 'xrules-bundle', version: 1, exportedAt: new Date().toISOString(), source: { projectId: p.id, project: p.name, environment: currentEnvironment(), product: q.product || null }, parts, ...(leftOut && { leftOut }) };
}

// ---------------------------------------------------------------------------------------------- files
const fileName = (key: string) => key.replace(/[^\p{L}\p{N}._ -]+/gu, '_').trim().slice(0, 120) || '_';
/** A zip of readable YAML: bundle.yaml plus one folder per kind and one file per object (fits a Git repository). */
export async function toZip(b: Bundle): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('bundle.yaml', YAML.stringify({ format: b.format, version: b.version, exportedAt: b.exportedAt, source: b.source, kinds: Object.keys(b.parts), ...(b.leftOut && { leftOut: b.leftOut }) }));
  for (const [k, items] of Object.entries(b.parts)) {
    const used = new Set<string>();
    for (const it of items || []) { let n = fileName(it.key); while (used.has(n)) n += '_'; used.add(n); zip.file(`${k}/${n}.yaml`, YAML.stringify(it, { lineWidth: 0 })); }
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
export async function fromZip(buf: Buffer): Promise<Bundle> {
  const zip = await JSZip.loadAsync(buf);
  const headFile = zip.file('bundle.yaml'); if (!headFile) throw new ValidationError('bundle.yaml is missing from the zip');
  const head = YAML.parse(await headFile.async('string'));
  const parts: any = {};
  for (const f of Object.values(zip.files)) {
    const m = f.name.match(/^([A-Za-z]+)\/(.+)\.ya?ml$/); if (!m || f.dir) continue;
    if (!(KINDS as readonly string[]).includes(m[1])) continue;
    (parts[m[1]] ||= []).push(YAML.parse(await f.async('string')));
  }
  for (const k of Object.keys(parts)) parts[k].sort((a: any, b: any) => String(a.key).localeCompare(String(b.key)));
  return { ...head, parts };
}
/** Accept a bundle as JSON, YAML text or base64 zip. */
export async function readBundle(body: any): Promise<Bundle> {
  let b: any = body?.bundle ?? body;
  if (typeof body?.zip === 'string') b = await fromZip(Buffer.from(body.zip, 'base64'));
  else if (typeof b === 'string') b = YAML.parse(b);
  validateShape(b);
  for (const r of b.parts.rules || []) { const what = `Rule "${r.name || r.key}"`; assertScriptLanguage(r.type, r.definition, what); assertDates(r.type, r.definition, what); }
  return b;
}
function validateShape(b: any) {
  if (!b || b.format !== 'xrules-bundle' || !b.parts || typeof b.parts !== 'object') throw new ValidationError('Not an xRules bundle (format: xrules-bundle)');
  for (const [k, items] of Object.entries(b.parts)) {
    if (!(KINDS as readonly string[]).includes(k)) throw new ValidationError(`Unknown kind "${k}" in the bundle`);
    if (!Array.isArray(items)) throw new ValidationError(`${k} must be a list`);
    const keys = new Set<string>();
    for (const it of items as any[]) { if (!it?.key) throw new ValidationError(`An item in ${k} has no key`); if (keys.has(it.key)) throw new ValidationError(`${k}: "${it.key}" is in the bundle twice`); keys.add(it.key); }
  }
}

// ---------------------------------------------------------------------------------------------- compare
const same = (a: any, b: any) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));
// compare content, not bookkeeping: version and status move on every publish
// and what is empty is empty, however it was stored; where a library line came from is worked out again, not content
const none = (v: any) => v == null || (typeof v === 'object' && !Object.keys(v).length);
function norm(o: any): any {
  if (!o || typeof o !== 'object') return o; if (Array.isArray(o)) return o.map(norm);
  const { version: _v, status: _s, ...rest } = o;
  for (const k of ['ruleVariables', 'inputSchema', 'outputSchema', 'libraryRef']) if (none(rest[k])) delete rest[k];
  if (rest.libraryRef?.itemId) { const { origins: _o, version: _lv, diff, ...ref } = rest.libraryRef; rest.libraryRef = { ...ref, ...(!none(diff) && { diff }) }; }
  return Object.fromEntries(Object.keys(rest).sort().map(k => [k, norm(rest[k])]));
}
function fieldsChanged(a: any, b: any) { const x = norm(a || {}), y = norm(b || {}); return Array.from(new Set([...Object.keys(x), ...Object.keys(y)])).filter(k => k !== 'key' && JSON.stringify(x[k]) !== JSON.stringify(y[k])); }

export function diff(from: Bundle['parts'], to: Bundle['parts']) {
  const out: { kind: Kind; key: string; change: 'added' | 'removed' | 'changed'; fields?: string[] }[] = [];
  for (const k of KINDS) {
    if (!from[k] && !to[k]) continue;
    const a = new Map((from[k] || []).map(x => [x.key, x])); const b = new Map((to[k] || []).map(x => [x.key, x]));
    for (const [key, x] of b) { const y = a.get(key); if (!y) out.push({ kind: k, key, change: 'added' }); else if (!same(x, y)) out.push({ kind: k, key, change: 'changed', fields: fieldsChanged(y, x) }); }
    for (const key of a.keys()) if (!b.has(key) && to[k]) out.push({ kind: k, key, change: 'removed' });
  }
  return out;
}

/** What an import would do: added / changed / unchanged, and conflicts (changed here after the bundle was exported);
 *  what this person may not import, what waits for approval or is locked here, and the live values and APIs that stay. */
export async function previewImport(projectId: string, bundle: Bundle, user: AuthUser) {
  const p = await assertProjectAccess(projectId, user, 'write');
  const out = await previewOf(p, bundle, false, await (await import('../services/view.js')).mayViewProducts(p.id, user));
  const waiting = await waitingHere(p.id, bundle), locked = await lockedHere(p.id, bundle, user); const approval = await needsApproval(p.id);
  const todo = out.rows.filter(r => WRITES.has(r.change) && !waiting.has(`${r.kind}:${r.key}`) && !locked.has(`${r.kind}:${r.key}`));
  const types = new Map((approval ? await typeChangesOf(p.id, bundle) : []).map(x => [`rules:${x.key}`, x.why]));
  const keys = new Set(todo.map(r => `${r.kind}:${r.key}`)); const renames = await renamesOf(p.id, bundle, keys);
  const blocked = new Map([...types].map(([k, why]) => [k, `Not possible: ${why}. Give it another key in the file, or leave it out`]));
  if (approval) for (const [kind, x] of await namesTaken(p.id, todo)) blocked.set(`${kind}:${x.name}`, `Not possible: "${x.name}" is the name of another one: ${x.why}, and would find the imported one instead. Give it another key in the file, or leave it out`);
  return { ...out, rows: out.rows.map(r => { const k = `${r.kind}:${r.key}`; return !WRITES.has(r.change) ? r : waiting.has(k) ? { ...r, waiting: true, note: 'Waiting for approval here: it is left as it is' } : locked.has(k) ? { ...r, locked: true, note: 'Locked here by somebody else: it is left as it is' } : blocked.has(k) ? { ...r, blocked: blocked.get(k), note: blocked.get(k) } : r; }),
    waiting: Array.from(waiting), locked: Array.from(locked), keptLive: await keptLiveOf(p.id, bundle, approval, renames), keptTunable: approval ? await keptTunableOf(p.id, bundle) : [], keptApis: approval ? await keptApisOf(p.id, bundle) : [], notAllowed: await notAllowed(p, bundle, keys, user) };
}
const WRITES = new Set<string>(['added', 'changed', 'conflict']);
/** New rules and flows by a name under which a live product calls one of another project: they would catch those calls. */
async function namesTaken(projectId: string, todo: { kind: string; key: string; change: string }[]) {
  const { namesInUse } = await import('./live-use.js'); const added = (k: 'rules' | 'flows') => todo.filter(r => r.kind === k && r.change === 'added').map(r => r.key);
  return [...(await namesInUse(projectId, 'rule', added('rules'))).map(x => ['rules', x] as const), ...(await namesInUse(projectId, 'flow', added('flows'))).map(x => ['flows', x] as const)];
}

/** Rules, flows and APIs of the bundle that wait for approval here: the approver must find what was submitted, so they are not overwritten. */
async function waitingHere(projectId: string, bundle: Bundle): Promise<Set<string>> {
  const out = new Set<string>();
  const pending = async (kind: Kind, d: any) => { const keys = (bundle.parts[kind] || []).map(x => x.key); if (!keys.length) return;
    for (const x of await d.findMany({ where: { projectId, reviewState: 'PENDING' }, select: { slug: true } })) if (keys.includes(x.slug)) out.add(`${kind}:${x.slug}`); };
  await pending('rules', prisma.rule); await pending('flows', prisma.flow); await pending('apis', prisma.apiSpec);
  return out;
}

const needsApproval = async (projectId: string) => (await import('../services/governance.service.js')).reviewRequired(projectId);

/** Rules and flows of the bundle that somebody else locked here (an API has no lock; a flow does not say who locked it). */
async function lockedHere(projectId: string, bundle: Bundle, user: AuthUser): Promise<Set<string>> {
  const has = (kind: Kind, slug: string) => (bundle.parts[kind] || []).some(x => x.key === slug);
  const rules = (await prisma.rule.findMany({ where: { projectId, locked: true }, select: { slug: true, lockedById: true } })).filter(r => r.lockedById !== user.userId && has('rules', r.slug));
  const flows = (await prisma.flow.findMany({ where: { projectId, locked: true }, select: { slug: true } })).filter(f => has('flows', f.slug));
  return new Set([...rules.map(r => `rules:${r.slug}`), ...flows.map(f => `flows:${f.slug}`)]);
}

const TYPE_NAME: Record<string, string> = { DECISION_TABLE: 'decision table', DECISION_TREE: 'decision tree', FORMULA: 'formula', AI_AGENT: 'AI rule' };
const typeName = (t: any) => { const n = TYPE_NAME[String(t)] || String(t).toLowerCase().replace(/_/g, ' '); return `${/^[aeio]/i.test(n) ? 'an' : 'a'} ${n}`; };
/** Rules with an approved version that the bundle has as another type. The type is not part of a version: callers would get the approved lines run as the new type. */
async function typeChangesOf(projectId: string, bundle: Bundle): Promise<{ key: string; why: string }[]> {
  const inBundle = bundle.parts.rules || []; if (!inBundle.length) return [];
  const other = (await prisma.rule.findMany({ where: { projectId, slug: { in: inBundle.map(r => String(r.key)) } }, select: { id: true, slug: true, type: true } })).flatMap(h => { const r = inBundle.find(x => x.key === h.slug); return r?.type && r.type !== h.type ? [{ ...h, to: r.type }] : []; }); if (!other.length) return [];
  const live = new Set((await prisma.ruleVersion.findMany({ where: { ruleId: { in: other.map(h => h.id) }, status: 'PUBLISHED' }, select: { ruleId: true } })).map(v => v.ruleId));
  return other.filter(h => live.has(h.id)).map(h => ({ key: h.slug, why: `"${h.slug}" is ${typeName(h.type)} here with an approved version, and ${typeName(h.to)} in the file` }));
}

/** Live settings the bundle would take the live mark off. */
async function keptTunableOf(projectId: string, bundle: Bundle): Promise<string[]> {
  const off = (bundle.parts.productSettings || []).filter(s => !s.tunable).map(s => String(s.key).toLowerCase()); if (!off.length) return [];
  return (await prisma.productSetting.findMany({ where: { projectId, deletedAt: null, tunable: true }, select: { name: true } })).map(r => r.name).filter(n => off.includes(n.toLowerCase()));
}

/** What the bundle would change for the callers of a live API: its address, the flow behind an operation, a new operation. In words. */
async function keptApisOf(projectId: string, bundle: Bundle): Promise<{ key: string; kept: string[] }[]> {
  const inBundle = bundle.parts.apis || []; if (!inBundle.length) return [];
  const live = await prisma.apiSpec.findMany({ where: { projectId, status: 'PUBLISHED' }, include: { operations: true } });
  const slugs = new Map((await prisma.flow.findMany({ where: { projectId }, select: { id: true, slug: true } })).map(f => [f.id, f.slug]));
  return inBundle.flatMap(s => { const h = live.find(x => x.slug === s.key); if (!h) return []; const kept: string[] = [];
    if ((s.basePath && s.basePath !== h.basePath) || (s.version || 1) !== h.version) kept.push(`the address stays /${h.basePath}/v${h.version}`);
    for (const o of s.operations || []) { const op = h.operations.find(x => x.method === o.method && x.path === o.path);
      if (!op) kept.push(`${o.method} ${o.path} is not added`); else if (o.flow && o.flow !== slugs.get(op.flowId)) kept.push(`${o.method} ${o.path} still runs ${slugs.get(op.flowId)}, not ${o.flow}`); }
    return kept.length ? [{ key: s.key, kept }] : []; });
}

const KIND_NAME: Record<Kind, string> = { words: 'words', valueSets: 'lists', reasonCodes: 'reasons', productSettings: 'product values', topics: 'products', rules: 'rules', flows: 'flows', apis: 'APIs', testCases: 'test cases', connections: 'connections' };
/**
 * The parts of a bundle this person has no right to write, by kind: rules by where they belong (product, shared rules, models),
 * flows and APIs by integration, words, lists and reasons by data, values and products by product, test cases by what they test.
 * Whoever may release the whole project imports the whole bundle (that is how an environment is filled); a release team of some
 * products imports those and what is new here, the rest needs the right of its area. People in no team are decided by the project
 * role, and test cases of flows and operations by the integration role too, as when they are written by hand (testing.ts).
 */
async function notAllowed(p: { id: string; workspaceId: string }, bundle: Bundle, todo: Set<string>, user: AuthUser): Promise<{ kind: Kind; keys: string[]; why: string }[]> {
  const acc = await import('../services/access.service.js');
  const teams = await acc.teamsOf(p.workspaceId, user);
  if (!teams.length && !(bundle.parts.testCases || []).some(c => todo.has(`testCases:${c.key}`))) return [];
  if (await assertProjectReleaser(p.id, user, { bundle }).then(() => true, e => { if (e instanceof ForbiddenError) return false; throw e; })) return [];
  const noTeam = teams.length ? null : await acc.can(user, 'integration', 'edit', { workspaceId: p.workspaceId, projectId: p.id }); if (noTeam?.allowed) return [];
  const releasing = teams.filter(t => acc.rightsIn(t, 'release').includes('release') && (!t.projects?.length || t.projects.includes(p.id)));
  const releases = (r: Ref) => releasing.length > 0 && (r.fresh || (r.area === 'products' && (r.product ? releasing.some(t => !t.products.length || t.products.includes(r.product!)) : r.topicId !== undefined)));
  const { model } = await acc.getConfig(p.workspaceId);
  type Ref = { area: any; product?: string | null; topicId?: string | null; tags?: string[]; resourceType?: string; resourceId?: string; fresh?: boolean };
  const deny = (r: Ref) => { if (releases(r)) return null; const { area, fresh: _f, ...ctx } = r; const x = acc.decide({ role: 'MEMBER' }, teams, model, area, 'edit', { ...ctx, workspaceId: p.workspaceId, projectId: p.id }); return x.allowed ? null : x.reason!; };
  const topicsHere = await prisma.topic.findMany({ where: { projectId: p.id, deletedAt: null }, orderBy: { createdAt: 'asc' } }); const keyOf = topicKeys(topicsHere);
  const topics = new Map(topicsHere.map(t => [keyOf.get(t.id)!, { id: t.id as string | null, product: t.product }]));
  const incoming = new Map((bundle.parts.topics || []).map(t => [t.key, t.product ?? null]));
  const rules = new Map((await prisma.rule.findMany({ where: { projectId: p.id }, select: { id: true, slug: true, type: true, topicId: true, tags: true, library: true, outputSchema: true } })).map(r => [r.slug, r]));
  const flows = new Map((await prisma.flow.findMany({ where: { projectId: p.id }, select: { id: true, slug: true, kind: true, topicId: true, tags: true } })).map(f => [f.slug, f]));
  const settings = await prisma.productSetting.findMany({ where: { projectId: p.id, deletedAt: null } });
  // what is here already may be in use by a product of another team; what is new is used by nothing yet
  const where = { projectId: p.id, deletedAt: null }; const here = new Set(!releasing.length ? [] : (await Promise.all([
    prisma.vocabularyTerm.findMany({ where, select: { term: true } }).then(l => l.map(x => `words:${x.term}`)), prisma.valueSet.findMany({ where, select: { name: true } }).then(l => l.map(x => `valueSets:${x.name}`)),
    prisma.reasonCode.findMany({ where, select: { code: true } }).then(l => l.map(x => `reasonCodes:${x.code}`)), prisma.apiSpec.findMany({ where: { projectId: p.id }, select: { slug: true } }).then(l => l.map(x => `apis:${x.slug}`))])).flat());
  const productOf = (id?: string | null) => topicsHere.find(t => t.id === id)?.product ?? null;
  const ofTopic = (key: string): Ref[] => { const h = topics.get(key); const out: Ref[] = []; if (h) out.push({ area: 'products', product: h.product, topicId: h.id }); if (!h || (incoming.has(key) && incoming.get(key) !== h.product)) out.push({ area: 'products', product: incoming.get(key) ?? null, topicId: h?.id ?? null }); return out; };
  // where a thing is now and where the bundle puts it: both are changed
  const ofRule = (key: string): Ref[] => { const h = rules.get(key); const b = (bundle.parts.rules || []).find(r => r.key === key); const out: Ref[] = []; const fresh = !h;
    if (h) { const at = { tags: h.tags, resourceType: 'rule', resourceId: h.id }; out.push(acc.isCard(h) ? { area: 'models', ...at } : h.topicId ? { area: 'products', product: productOf(h.topicId), topicId: h.topicId, ...at } : { area: 'shared_rules', ...at }); }
    if (b) { const at = { tags: b.tags || [], ...(h ? { resourceType: 'rule', resourceId: h.id } : {}) }; out.push(...(acc.isCard(b) ? [{ area: 'models', ...at, fresh }] : b.topic ? ofTopic(b.topic).map(x => ({ ...x, ...at })) : [{ area: 'shared_rules', ...at, fresh }])); }
    return out; };
  const ofFlow = (key: string): Ref[] => { const h = flows.get(key); const b = (bundle.parts.flows || []).find(f => f.key === key); const out: Ref[] = [];
    if (h) { const at = { tags: h.tags, resourceType: 'decision_flow', resourceId: h.id }; out.push(h.topicId && h.kind === 'DECISION' ? { area: 'products', product: productOf(h.topicId), topicId: h.topicId, ...at } : { area: 'integration', ...at }); }
    if (b) out.push(...(b.topic && String(b.kind || 'DECISION') === 'DECISION' ? ofTopic(b.topic) : [{ area: 'integration', fresh: !h, ...(h ? { tags: h.tags, resourceType: 'decision_flow', resourceId: h.id } : {}) }]));
    return out; };
  const ofSetting = (s: any): Ref[] => { const h: any = settings.find(x => x.name.toLowerCase() === String(s.key).toLowerCase()); const a = h?.values || {}, b = s.values || {};
    const of = Object.keys(b).filter(k => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null));
    return of.length ? of.map(product => ({ area: 'products', product })) : [{ area: 'products' }]; };
  const refs = (kind: Kind, x: any): Ref[] => kind === 'words' || kind === 'valueSets' || kind === 'reasonCodes' ? [{ area: 'data', fresh: !here.has(`${kind}:${x.key}`) }] : kind === 'apis' ? [{ area: 'integration', fresh: !here.has(`apis:${x.key}`) }] : kind === 'topics' ? ofTopic(x.key)
    : kind === 'rules' ? ofRule(x.key) : kind === 'flows' ? ofFlow(x.key) : kind === 'productSettings' ? ofSetting(x)
    : kind === 'testCases' ? (x.targetType === 'rule' ? ofRule(x.target) : x.targetType === 'decision_flow' ? ofFlow(x.target) : x.targetType === 'topic' ? ofTopic(x.target) : [{ area: 'integration' }]) : [];
  const out: { kind: Kind; keys: string[]; why: string }[] = [];
  for (const kind of KINDS) {
    const keys: string[] = []; let why = '';
    for (const x of bundle.parts[kind] || []) if (todo.has(`${kind}:${x.key}`)) { const no = noTeam ? (kind === 'testCases' && refs(kind, x).some(r => r.area === 'integration') ? noTeam.reason! : null) : refs(kind, x).map(deny).find(Boolean); if (no) { keys.push(x.key); why ||= no; } }
    if (keys.length) out.push({ kind, keys, why });
  }
  return out;
}

/**
 * The values a setting has after a bundle is written. An import never removes the values of products the file does not hold, whoever made the
 * file and whatever they could see. `restore`: an approved rollback puts back the whole release, which a server made with everything in it.
 */
const valuesAfter = (here: any, bundle: Bundle, s: any, restore = false): Record<string, any> => ({ ...(!restore || bundle.source?.product ? here || {} : {}), ...(s.values || {}) });
type Rename = { from: string; to: string };
/** Products of this project that get another name by the bundle: their settings go along, as with a rename by hand (topics.update). */
async function renamesOf(projectId: string, bundle: Bundle, todo: Set<string>): Promise<Rename[]> {
  if (!(bundle.parts.topics || []).some(t => todo.has(`topics:${t.key}`))) return [];
  const here = await prisma.topic.findMany({ where: { projectId, deletedAt: null }, orderBy: { createdAt: 'asc' } }); const keys = topicKeys(here);
  return here.flatMap(t => { const b = bundle.parts.topics!.find(x => x.key === keys.get(t.id)); return b?.product && t.product && b.product !== t.product && todo.has(`topics:${b.key}`) ? [{ from: t.product, to: String(b.product) }] : []; });
}
/** The values with those of a renamed product under its new name too, where that one has none. */
const renamed = (values: Record<string, any>, renames: Rename[]) => { const out = { ...values }; for (const r of renames) if ((out[r.to] ?? '') === '' && r.from in out) out[r.to] = out[r.from]; return out; };

/**
 * Values approved through Live settings that a bundle would put back: they stay. A setting that may be changed live belongs to
 * the approval that set it, not to a release made before it (or in another installation, which does not know of it).
 * `held`: an import where approval is required changes no value of a live setting at all, whatever its file says of its own date
 * and origin; it only gives a first value to a product that has none, as the settings table does.
 */
export interface KeptLive { name: string; product: string; value: any; inRelease: any }
export async function keptLiveOf(projectId: string, bundle: Bundle, held = false, renames: Rename[] = [], restore = false): Promise<KeptLive[]> {
  const inBundle = bundle.parts.productSettings || []; if (!inBundle.length) return [];
  const rows = (await prisma.productSetting.findMany({ where: { projectId, deletedAt: null } })).filter(r => (r as any).tunable); if (!rows.length) return [];
  const asked = await prisma.reviewRequest.findMany({ where: { projectId, targetType: 'param_change', status: 'APPROVED' } });
  const last = new Map<string, { to: any; at: number }>();
  for (const r of asked) { const s: any = r.snapshot || {}; if (!s.applied) continue; const at = +new Date(s.appliedAt || r.decidedAt || 0);
    for (const c of s.changes || []) { const k = `${c.settingId}|${c.product}`; if (at >= (last.get(k)?.at ?? -1)) last.set(k, { to: c.to, at }); } }
  const newer = (at: number) => bundle.source?.projectId === projectId && +new Date(bundle.exportedAt || 0) > at;   // made here after the approval: it knows of it
  const out: KeptLive[] = [];
  for (const s of inBundle) {
    const row = rows.find(r => r.name.toLowerCase() === String(s.key).toLowerCase()); if (!row) continue;
    for (const [product, value] of Object.entries<any>(renamed((row.values as any) || {}, renames))) {
      const live = last.get(`${row.id}|${product}`); const inRelease = s.values?.[product] ?? null;
      if (JSON.stringify(inRelease) === JSON.stringify(value)) continue;
      if (held ? value == null || value === '' : !live || JSON.stringify(live.to) !== JSON.stringify(value) || newer(live.at)) continue;
      if ((!restore || bundle.source?.product) && !(product in (s.values || {}))) continue;   // it is not touched
      out.push({ name: row.name, product, value, inRelease });
    }
  }
  return out;
}

/** A product the file holds without a value for this setting, which has one here: an import never clears it, so it is said. The value itself only to who may view the product. */
function staysOf(bundle: Bundle, s: any, after: Record<string, any>, may: (product: string) => boolean): string | undefined {
  const held = new Set([bundle.source?.product, ...(bundle.parts.topics || []).map(t => t.product)].filter(Boolean)); const empty = (v: any) => v == null || v === '';
  const kept = Object.entries(after || {}).filter(([p, v]) => held.has(p) && !empty(v) && empty(s.values?.[p]));
  return kept.map(([p, v]) => `${p} keeps ${!may(p) ? 'its value' : typeof v === 'object' ? JSON.stringify(v) : v} here: the file has no value for it`).join('; ') || undefined;
}
async function previewOf(p: { id: string; name: string }, bundle: Bundle, restore = false, may: (product: string) => boolean = () => true) {
  const kinds = KINDS.filter(k => bundle.parts[k]);
  const { parts, stamps } = await build(p.id, { kinds, product: bundle.source?.product || null });
  const exported = new Date(bundle.exportedAt || 0);
  const rows: { kind: Kind; key: string; change: 'added' | 'changed' | 'unchanged' | 'conflict' | 'not imported'; fields?: string[]; note?: string }[] = [];
  for (const k of kinds) {
    const here = new Map((parts[k] || []).map(x => [x.key, x]));
    for (const x of bundle.parts[k] || []) {
      const h = here.get(x.key); const it = k === 'productSettings' && h ? { ...x, values: valuesAfter(h.values, bundle, x, restore) } : x;
      if (k === 'connections') { rows.push(h ? { kind: k, key: it.key, change: 'unchanged' } : { kind: k, key: it.key, change: 'not imported', note: 'Create this connection here with its own settings' }); continue; }
      if (!h) { rows.push({ kind: k, key: it.key, change: 'added' }); continue; }
      const stays = k === 'productSettings' ? staysOf(bundle, x, it.values, may) : undefined;
      if (same(h, it)) { rows.push({ kind: k, key: it.key, change: 'unchanged', ...(stays && { note: stays }) }); continue; }
      const st = stamps.get(`${k}:${it.key}`);
      rows.push({ kind: k, key: it.key, change: st && st > exported && bundle.source?.projectId === p.id ? 'conflict' : 'changed', fields: fieldsChanged(h, it), note: [st && st > exported && `Changed here ${st.toISOString()}, after the bundle was exported`, stays].filter(Boolean).join('. ') || undefined });
    }
  }
  const count = (c: string) => rows.filter(r => r.change === c).length;
  // environment-specific values: what the bundle carries per environment, against this project's environments
  const hereEnvs = await prisma.environment.findMany({ where: { projectId: p.id }, select: { name: true, overrides: true } });
  const envMap = (bundle.envValues || []).map(ev => { const h = hereEnvs.find(e => e.name.toUpperCase() === ev.environment.toUpperCase()); return { environment: ev.environment, existsHere: !!h, values: Object.entries(ev.values || {}).map(([k, v]) => ({ key: k, incoming: v, here: (h?.overrides as any)?.[k] ?? null })) }; });
  return { envValues: envMap, project: { id: p.id, name: p.name }, source: bundle.source, exportedAt: bundle.exportedAt, ...(Number(bundle.leftOut) > 0 && { leftOut: Number(bundle.leftOut) }), summary: { added: count('added'), changed: count('changed'), conflict: count('conflict'), unchanged: count('unchanged'), notImported: count('not imported') }, rows };
}

// ---------------------------------------------------------------------------------------------- apply
/** Going live: what callers get counts, not the working copy. The rules and flows whose approved content is not the bundle's. */
async function notLive(projectId: string, kind: Kind, items: any[]): Promise<string[]> {
  const { contentOf, liveVersionOf } = await import('../services/live-version.js'); const out: string[] = [];
  for (const x of items) {
    if (kind === 'rules') {
      const r = await prisma.rule.findFirst({ where: { projectId, slug: x.key }, select: { id: true } }); const v = r && await liveVersionOf(r.id);
      if (v && !same({ ...contentOf(v) }, { ...contentOf(v), ...Object.fromEntries(['definition', 'ruleVariables', 'inputSchema', 'outputSchema'].filter(k => k in x).map(k => [k, x[k]])) })) out.push(x.key);
    } else {
      const f = await prisma.flow.findFirst({ where: { projectId, slug: x.key }, select: { id: true } });
      const v = f && await prisma.flowVersion.findFirst({ where: { flowId: f.id, status: 'PUBLISHED' }, orderBy: { version: 'desc' } });
      if (v && !same(v.graph, x.graph)) out.push(x.key);
    }
  }
  return out;
}

/**
 * Write a bundle into a project: create or update by key, never delete. `skip` = "kind:key" left as they are
 * (conflicts the user chose to keep). `publish` = changed rules and flows go live (rollback, promote).
 * `approved` = the change was approved as a whole (rollback, emergency revert): the system writes it, without asking for the
 * rights of the person it is done for. Everything else needs the right for each kind it writes, asked before anything is written.
 */
export async function applyBundle(projectId: string, bundle: Bundle, user: AuthUser, opts: { skip?: string[]; publish?: boolean; message?: string; approved?: boolean } = {}) {
  const p = opts.approved ? await prisma.project.findFirst({ where: { id: projectId } }) : await assertProjectAccess(projectId, user, 'write');
  if (!p) throw new NotFoundError('Project');
  // going live needs an approval: an approved rollback / fix-session revert says so; a plain import where the project
  // requires review brings everything in as drafts (each one then goes through approval like any edit)
  const gov = await import('../services/governance.service.js');
  const { liveVersionOf } = await import('../services/live-version.js'); const { refFor } = await import('./library.js');
  const publishAsked = !!opts.publish;
  opts = { ...opts, publish: publishAsked && (!!opts.approved || !(await gov.reviewRequired(p.id))) };
  // what is live and has its own approval (live settings, a published API) is not changed by a file somebody uploads
  const held = !opts.approved && await gov.reviewRequired(p.id);
  const keptDraft: string[] = [];
  const skip = new Set(opts.skip || []);
  const preview = await previewOf(p, bundle, opts.approved);
  const todo = new Set(preview.rows.filter(r => r.change === 'added' || r.change === 'changed' || r.change === 'conflict').map(r => `${r.kind}:${r.key}`).filter(k => !skip.has(k)));
  if (opts.publish) for (const k of ['rules', 'flows'] as Kind[]) for (const x of await notLive(p.id, k, bundle.parts[k] || [])) if (!skip.has(`${k}:${x}`)) todo.add(`${k}:${x}`);
  const waiting: string[] = [], locked: string[] = [];
  if (!opts.approved) {
    for (const k of await waitingHere(p.id, bundle)) if (todo.delete(k)) waiting.push(k);
    for (const k of await lockedHere(p.id, bundle, user)) if (todo.delete(k)) locked.push(k);
    const no = await notAllowed(p, bundle, todo, user);
    if (no.length) throw new ForbiddenError(`Nothing was imported. You may not change: ${no.map(x => `${KIND_NAME[x.kind]} (${x.keys.length}): ${x.why}`).join('; ')}. Leave these parts out, or ask someone with the release right to import the bundle`);
    // test cases, addresses and flows that are integration here and in the file decide nothing
    const decides = new Set([...(bundle.parts.flows || []).map(f => ({ slug: f.key, kind: f.kind })), ...(await prisma.flow.findMany({ where: { projectId: p.id }, select: { slug: true, kind: true } }))].filter(f => String(f.kind || 'DECISION') === 'DECISION').map(f => `flows:${f.slug}`));
    if (Array.from(todo).some(k => !/^(testCases|apis):/.test(k) && (!k.startsWith('flows:') || decides.has(k)))) await assertNotFrozen(p.id, user);
  }
  if (held) {
    const types = (await typeChangesOf(p.id, bundle)).filter(x => todo.has(`rules:${x.key}`));
    if (types.length) throw new AppError('TYPE_CHANGE', `Nothing was imported. ${types.map(x => x.why).join('; ')}. Callers run the approved version, so the type stays: give ${types.length > 1 ? 'these rules' : 'the rule'} another key in the file, or leave ${types.length > 1 ? 'them' : 'it'} out`, 409);
    const taken = (await namesTaken(p.id, preview.rows.filter(r => todo.has(`${r.kind}:${r.key}`)))).map(([, x]) => x);
    if (taken.length) throw new AppError('IN_USE', `Nothing was imported. ${taken.map(x => `"${x.name}" is the name of another one: ${x.why}`).join('; ')}, and would find the imported one instead. Give it another key in the file, or leave it out`, 409);
  }
  const writes = (name: string) => Array.from(todo).some(t => t.startsWith('productSettings:') && t.slice(16).toLowerCase() === name.toLowerCase());
  const renames = await renamesOf(p.id, bundle, todo); const keptLive = (await keptLiveOf(p.id, bundle, held, renames, opts.approved)).filter(k => writes(k.name));
  const keptTunable = held ? (await keptTunableOf(p.id, bundle)).filter(writes) : [];
  const keptApis = held ? (await keptApisOf(p.id, bundle)).filter(a => todo.has(`apis:${a.key}`)) : [];
  const go = (k: Kind, key: string) => todo.has(`${k}:${key}`);
  const done: string[] = [];
  const P = bundle.parts;
  // callers keep the approved steps, reasons, lists and values of a live product until what is imported is approved
  const { keepLive, moved, approveAsIs, readAgain } = await import('./product-live.js');
  if (todo.size) await keepLive(p.id);
  if (renames.length) {
    const rows = await prisma.productSetting.findMany({ where: { projectId: p.id, deletedAt: null } }); const text = (v: any) => String(v ?? '').trim();
    // a live setting with another value under the new name would change without the approval of Live settings
    if (held) for (const r of renames) for (const s of rows.filter(x => x.tunable)) { const v: any = s.values || {}; if (text(v[r.from]) && text(v[r.to]) && text(v[r.from]) !== text(v[r.to]))
      throw new AppError('LIVE_SETTING', `Nothing was imported. The bundle renames ${r.from} to ${r.to}, and "${s.name}" is a live setting with another value for ${r.to} (${v[r.to]}) than for ${r.from} (${v[r.from]}). Ask in Live settings for the same value first, or leave the product out`, 409); }
    for (const s of rows) { const was: any = s.values || {}, values = renamed(was, renames); if (Object.keys(values).some(k => values[k] !== was[k])) await prisma.productSetting.update({ where: { id: s.id }, data: { values } }); }
  }

  // the copies know of a move before the row is written: in between a call would already run it in its new product
  const into = async <T>(item: { kind: 'rule' | 'flow'; id: string }, from: string | null, to: string | null, write: () => Promise<T>) => { await moved(item, from, to); try { return await write(); } catch (e) { await moved(item, to, from); throw e; } };

  for (const v of P.valueSets || []) if (go('valueSets', v.key)) {
    const hit = await prisma.valueSet.findFirst({ where: { projectId: p.id, name: v.key, deletedAt: null } });
    const data = { columns: v.columns || [], rows: v.rows ?? [], groups: v.groups ?? {} };
    if (hit) await prisma.valueSet.update({ where: { id: hit.id }, data: { ...data, version: hit.version + 1 } }); else await prisma.valueSet.create({ data: { projectId: p.id, name: v.key, ...data } });
    done.push(`valueSets:${v.key}`);
  }
  const sets = new Map((await prisma.valueSet.findMany({ where: { projectId: p.id, deletedAt: null } })).map(v => [v.name, v.id]));
  for (const w of P.words || []) if (go('words', w.key)) {
    const data = { path: w.path || w.key, type: w.type || 'text', values: w.values || [], description: w.description ?? null, unit: w.unit ?? null, valueSetId: w.valueSet ? sets.get(w.valueSet) || null : null, aggregate: w.aggregate ?? undefined };
    await prisma.vocabularyTerm.upsert({ where: { projectId_term: { projectId: p.id, term: w.key } }, update: { ...data, deletedAt: null }, create: { projectId: p.id, term: w.key, ...data } });
    done.push(`words:${w.key}`);
  }
  for (const c of P.reasonCodes || []) if (go('reasonCodes', c.key)) {
    const hit = await prisma.reasonCode.findFirst({ where: { projectId: p.id, code: c.key, deletedAt: null } });
    const data = { text: c.text || '', outcome: c.outcome || 'Decline', result: c.result ?? null, priority: c.priority ?? 100 };
    if (hit) await prisma.reasonCode.update({ where: { id: hit.id }, data }); else await prisma.reasonCode.create({ data: { projectId: p.id, code: c.key, ...data } });
    done.push(`reasonCodes:${c.key}`);
  }
  for (const s of P.productSettings || []) if (go('productSettings', s.key)) {
    const hit = await prisma.productSetting.findFirst({ where: { projectId: p.id, deletedAt: null, name: { equals: s.key, mode: 'insensitive' } } });
    const values = renamed(valuesAfter(hit?.values, bundle, s, opts.approved), renames);
    const stay = hit ? keptLive.filter(k => k.name === hit.name) : [];
    for (const k of stay) values[k.product] = k.value;
    if (hit) await prisma.productSetting.update({ where: { id: hit.id }, data: { values, tunable: !!s.tunable || !!stay.length || (held && !!hit.tunable) } as any });
    else await prisma.productSetting.create({ data: { projectId: p.id, name: s.key, values, tunable: !!s.tunable, position: await prisma.productSetting.count({ where: { projectId: p.id, deletedAt: null } }) } as any });
    done.push(`productSettings:${s.key}`);
  }
  const { keepAddress } = await import('./gateway-flow.js'); const { keptOf } = await import('./product-live.js'); const review = await gov.reviewRequired(p.id);
  const topicsHere = await prisma.topic.findMany({ where: { projectId: p.id, deletedAt: null }, orderBy: { createdAt: 'asc' } });
  const keyToTopic = new Map(Array.from(topicKeys(topicsHere)).map(([id, k]) => [k, id]));
  for (const t of P.topics || []) if (go('topics', t.key)) {
    const hitId = keyToTopic.get(t.key); const hit = hitId ? topicsHere.find(x => x.id === hitId) : null;
    const data = { name: t.name || t.key, description: t.description ?? null, goal: t.goal ?? null, shape: t.shape || 'questions', stages: t.stages ?? undefined, product: t.product ?? null, settings: t.settings ?? undefined };
    // a live product stays behind the gateway at the address callers use, whatever the file says
    const kept = hit && review ? keptOf(hit) : null; const g = kept && (hit!.settings as any)?.gateway;
    if (g?.enabled) { const s = t.settings ? { ...t.settings, gateway: held || !t.settings.gateway ? g : { ...t.settings.gateway, enabled: true, aliases: [...new Set([...(g.aliases || []), ...(t.settings.gateway.aliases || [])])] } } : hit!.settings; data.settings = keepAddress(s, kept, data) ?? s; }
    if (hit) await prisma.topic.update({ where: { id: hit.id }, data }); else await prisma.topic.create({ data: { projectId: p.id, createdById: user.userId, ...data } });
    done.push(`topics:${t.key}`);
  }
  const topicId = new Map(Array.from(topicKeys(await prisma.topic.findMany({ where: { projectId: p.id, deletedAt: null }, orderBy: { createdAt: 'asc' } }))).map(([id, k]) => [k, id]));
  for (const r of P.rules || []) if (go('rules', r.key)) {
    const hit = await prisma.rule.findFirst({ where: { projectId: p.id, slug: r.key } });
    const data: any = { name: r.name || r.key, description: r.description ?? null, type: r.type, topicId: r.topic ? topicId.get(r.topic) || null : null, library: !!r.library, definition: r.definition ?? {}, tags: r.tags || [] };
    // what the bundle does not hold (one from before variables were kept): going live, that comes from what is live now,
    // never from a draft someone has open; as an import it stays as it is
    const liveNow: any = hit && opts.publish ? await liveVersionOf(hit.id) : null;
    for (const k of ['ruleVariables', 'inputSchema', 'outputSchema'] as const) if (k in r || liveNow) data[k] = (k in r ? r[k] : liveNow[k]) ?? Prisma.DbNull;
    if ('libraryRef' in r) data.libraryRef = (await refFor(r.type, r.libraryRef, data.definition, p.id)) ?? Prisma.DbNull;
    // a rollback restores what was live: a decision that was never live keeps its own lines (its newer work is not
    // the release's to take back); it is listed so whoever rolled back can see it
    if (hit && opts.publish && !liveNow) { keptDraft.push(r.key); continue; }
    let rule;
    if (hit) rule = await into({ kind: 'rule', id: hit.id }, hit.topicId, data.topicId, () => prisma.rule.update({ where: { id: hit.id }, data: { ...data, version: hit.version + 1, status: 'DRAFT' } }));
    else rule = await prisma.rule.create({ data: { ...data, projectId: p.id, slug: r.key, createdById: user.userId } });
    if (opts.publish) {
      const version = await (await import('../services/live-version.js')).writeLive(rule, { message: opts.message || 'Imported', userId: user.userId });
      await gov.audit(p.id, user, 'rule.publish', 'rule', rule.id, { version, via: opts.message || 'import' });
    }
    done.push(`rules:${r.key}`);
  }
  for (const f of P.flows || []) if (go('flows', f.key)) {
    const hit = await prisma.flow.findFirst({ where: { projectId: p.id, slug: f.key } });
    const data: any = { name: f.name || f.key, kind: f.kind || 'DECISION', description: f.description ?? null, topicId: f.topic ? topicId.get(f.topic) || null : null, graph: f.graph ?? {}, inputSchema: f.inputSchema ?? undefined, outputSchema: f.outputSchema ?? undefined, schedule: f.schedule ?? undefined };
    let flow = hit ? await into({ kind: 'flow', id: hit.id }, hit.topicId, data.topicId, () => prisma.flow.update({ where: { id: hit.id }, data: { ...data, status: 'DRAFT' } })) : await prisma.flow.create({ data: { ...data, projectId: p.id, slug: f.key } });
    if (opts.publish) {
      const v = flow.version + 1;
      await prisma.flowVersion.create({ data: { flowId: flow.id, version: v, graph: flow.graph as any, inputSchema: flow.inputSchema as any, outputSchema: flow.outputSchema as any, status: 'PUBLISHED', message: opts.message || 'Imported' } });
      flow = await prisma.flow.update({ where: { id: flow.id }, data: { status: 'PUBLISHED', version: v } });
    }
    done.push(`flows:${f.key}`);
  }
  const flowId = new Map((await prisma.flow.findMany({ where: { projectId: p.id } })).map(f => [f.slug, f.id]));
  for (const s of P.apis || []) if (go('apis', s.key)) {
    let spec = await prisma.apiSpec.findFirst({ where: { projectId: p.id, slug: s.key } });
    if (held && spec?.status === 'PUBLISHED') { await draftOfLive(spec, s, flowId, user); done.push(`apis:${s.key}`); continue; }
    const data = { name: s.name || s.key, basePath: s.basePath, version: s.version || 1, description: s.description ?? null };
    spec = spec ? await prisma.apiSpec.update({ where: { id: spec.id }, data: { ...data, revision: spec.revision + 1 } }) : await prisma.apiSpec.create({ data: { ...data, projectId: p.id, workspaceId: p.workspaceId, slug: s.key } });
    for (const o of s.operations || []) {
      const fid = o.flow ? flowId.get(o.flow) : undefined; if (!fid) continue;
      const opData = { summary: o.summary ?? null, requestSchema: o.requestSchema ?? undefined, responseSchema: o.responseSchema ?? undefined };
      const op = await prisma.apiOperation.findFirst({ where: { specId: spec.id, method: o.method, path: o.path } });
      if (op) await prisma.apiOperation.update({ where: { id: op.id }, data: { ...opData, flowId: fid } }).catch(() => {});
      else await prisma.apiOperation.create({ data: { ...opData, specId: spec.id, method: o.method, path: o.path, flowId: fid } }).catch(() => {});
    }
    if (opts.publish) await prisma.apiSpec.update({ where: { id: spec.id }, data: { status: 'PUBLISHED' } });
    done.push(`apis:${s.key}`);
  }
  const ruleId = new Map((await prisma.rule.findMany({ where: { projectId: p.id } })).map(r => [r.slug, r.id]));
  const { NOT_RUN, otherCase } = await import('./testing.js');
  for (const c of P.testCases || []) if (go('testCases', c.key)) {
    const target = c.targetType === 'topic' ? topicId.get(c.target) : c.targetType === 'rule' ? ruleId.get(c.target) : c.targetType === 'decision_flow' ? flowId.get(c.target) : c.target;
    if (!target) continue;
    const hit = await prisma.testCase.findFirst({ where: { projectId: p.id, deletedAt: null, targetType: c.targetType, targetId: target, name: c.name } });
    const data = { input: c.input ?? {}, expectations: c.expectations ?? [] };
    if (hit) await prisma.testCase.update({ where: { id: hit.id }, data: { ...data, ...(otherCase(hit, data) && NOT_RUN) } }); else await prisma.testCase.create({ data: { ...data, projectId: p.id, name: c.name, targetType: c.targetType, targetId: target, ruleId: c.targetType === 'rule' ? target : null } });
    done.push(`testCases:${c.key}`);
  }
  if (opts.approved) {
    await approveAsIs((P.topics || []).map((t: any) => topicId.get(t.key)).filter((id: any): id is string => !!id), user);
    // the release brought its words, lists, reasons and settings back: a rule whose own lines are the same got no new version, so it takes them here
    const restored = (P.rules || []).map((r: any) => String(r.key)).filter((k: string) => !keptDraft.includes(k));
    await readAgain((await prisma.rule.findMany({ where: { projectId: p.id, slug: { in: restored } }, select: { id: true } })).map(r => r.id));
  }
  if (opts.publish) { const { invalidateArtifacts } = await import('./runner.js'); invalidateArtifacts(); }
  const { audit } = await import('../services/governance.service.js');
  await audit(p.id, user, 'bundle.import', 'project', p.id, { source: bundle.source, exportedAt: bundle.exportedAt, applied: done.length, items: done, skipped: Array.from(skip), published: !!opts.publish, keptDraft, ...(waiting.length && { waiting }), ...(locked.length && { locked }), ...(keptLive.length && { keptLive }), ...(keptTunable.length && { keptTunable }), ...(keptApis.length && { keptApis }) });
  return { applied: done, skipped: Array.from(skip), notImported: preview.rows.filter(r => r.change === 'not imported'), published: !!opts.publish,
    ...(publishAsked && !opts.publish && { note: 'Imported as drafts: this project needs approval before anything goes live' }), ...(keptDraft.length && { keptDraft }), waiting, locked, keptLive, keptTunable, keptApis };
}

/** An API that callers use: its name and description change at once, the schemas of its operations wait in its draft for approval, the rest stays. */
async function draftOfLive(spec: { id: string; draft: any; reviewState: string | null; name: string; description: string | null }, s: any, flowId: Map<string, string>, user: AuthUser) {
  const sorted = (v: any): any => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v ?? null);
  const differs = (a: any, b: any) => JSON.stringify(sorted(a)) !== JSON.stringify(sorted(b));
  const ops: Record<string, any> = { ...(spec.draft?.ops || {}) }; let n = 0;
  for (const op of await prisma.apiOperation.findMany({ where: { specId: spec.id } })) {
    const o = (s.operations || []).find((x: any) => x.method === op.method && x.path === op.path); if (!o || (o.flow && flowId.get(o.flow) !== op.flowId)) continue;
    const next: any = Object.fromEntries((['requestSchema', 'responseSchema'] as const).filter(k => o[k] && differs(o[k], op[k])).map(k => [k, o[k]]));
    const summary = 'summary' in o && differs(o.summary, op.summary) ? { summary: o.summary ?? null } : null;
    if (summary || Object.keys(next).length) { ops[op.id] = { ...(ops[op.id] || {}), ...next, meta: { ...(ops[op.id]?.meta || {}), ...summary } }; n++; }
  }
  await prisma.apiSpec.update({ where: { id: spec.id }, data: { name: s.name || spec.name, description: s.description ?? spec.description,
    ...(n && { draft: { ...(spec.draft || {}), ops, savedAt: new Date().toISOString(), savedBy: user.email || user.userId } as any, ...(spec.reviewState === 'APPROVED' && { reviewState: 'NONE' }) }) } });
}

// ---------------------------------------------------------------------------------------------- releases
/** The full snapshot a new release keeps (immutable: a release is never edited, only revoked). */
export async function snapshotFor(projectId: string, name: string): Promise<Bundle> {
  const p = await prisma.project.findUnique({ where: { id: projectId } });
  const { parts, notApproved } = await build(projectId, { approved: true });
  const envs = await prisma.environment.findMany({ where: { projectId }, select: { name: true, overrides: true } });
  const envValues = envs.filter(e => e.overrides && Object.keys(e.overrides as any).length).map(e => ({ environment: e.name, values: e.overrides as any }));
  return { format: 'xrules-bundle', version: 1, exportedAt: new Date().toISOString(), source: { projectId, project: p?.name || '', environment: currentEnvironment(), release: name }, parts, ...(notApproved.length && { notApproved }), ...(envValues.length ? { envValues } : {}) };
}

export async function compareReleases(aId: string, bId: string, user: AuthUser) {
  const [a, b] = await Promise.all([prisma.release.findUnique({ where: { id: aId } }), prisma.release.findUnique({ where: { id: bId } })]);
  if (!a || !b) throw new NotFoundError('Release');
  await assertView(a.projectId, user, 'release');
  if (a.projectId !== b.projectId) throw new ValidationError('Compare two releases of the same project');
  const pa = (a.manifest as any)?.bundle?.parts, pb = (b.manifest as any)?.bundle?.parts;
  if (pa && pb) return { from: { id: a.id, name: a.name }, to: { id: b.id, name: b.name }, full: true, changes: diff(pa, pb) };
  // older releases list versions only: compare those
  const asParts = (m: any) => ({ rules: (m?.rules || []).map((r: any) => ({ key: r.slug, v: r.version })), flows: (m?.flows || []).map((f: any) => ({ key: f.slug, v: f.version })) });
  return { from: { id: a.id, name: a.name }, to: { id: b.id, name: b.name }, full: false, changes: diff(asParts(a.manifest) as any, asParts(b.manifest) as any) };
}

/** Ask to roll back: an approver must agree; approving restores the old release and makes a new release equal to it. */
export async function requestRollback(releaseId: string, note: string | undefined, user: AuthUser) {
  const rel = await prisma.release.findUnique({ where: { id: releaseId } }); if (!rel) throw new NotFoundError('Release');
  await assertProjectReleaser(rel.projectId, user, rel.manifest);
  if (!(rel.manifest as any)?.bundle) throw new ValidationError(`Release ${rel.name} lists versions only, so it cannot be restored`);
  const frozen = await frozenRollback(rel, user); if (frozen) throw new AppError('PROJECT_FROZEN', frozen, 409);
  // the approver sees which approved live values stay as they are
  const keptLive = await keptLiveOf(rel.projectId, (rel.manifest as any).bundle, false, [], true);
  await prisma.reviewRequest.updateMany({ where: { targetType: 'rollback', projectId: rel.projectId, status: 'PENDING' }, data: { status: 'WITHDRAWN', decidedAt: new Date() } });
  const { audit, rollbackChanges } = await import('../services/governance.service.js');
  // what it changes, as it is now: a decided request still shows it
  const changes = await rollbackChanges({ targetType: 'rollback', targetId: rel.id, projectId: rel.projectId, snapshot: { environment: currentEnvironment() } }).catch(() => null);
  const r = await prisma.reviewRequest.create({ data: { projectId: rel.projectId, targetType: 'rollback', targetId: rel.id, title: `Roll back to ${rel.name}`, submittedBy: user.email || user.userId, submittedById: user.userId, note, snapshot: { releaseId: rel.id, release: rel.name, environment: currentEnvironment(), keptLive, ...(changes && { changes }) } as any } });
  await audit(rel.projectId, user, 'rollback.request', 'release', rel.id, { release: rel.name, ...(keptLive.length && { keptLive }) });
  return r;
}

/** `o`: what the request said, and who asked and agreed; it is kept with the change of release. */
export async function performRollback(releaseId: string, user: AuthUser, o: { note?: string | null; requestedBy?: string; approvedBy?: string } = {}) {
  const rel = await prisma.release.findUnique({ where: { id: releaseId } }); if (!rel) throw new NotFoundError('Release');
  const bundle = (rel.manifest as any).bundle as Bundle;
  const res = await applyBundle(rel.projectId, bundle, user, { publish: true, approved: true, message: `Rollback to ${rel.name}` });
  const name = `${rel.name} (rollback ${localStamp()})`; const why = noteOf(o.note);
  const { create } = await import('../services/releases.service.js');
  const created = await create({ projectId: rel.projectId, name, description: `Rollback to ${rel.name}${why ? `: ${why}` : ''}`, rolledBackFrom: rel.id } as any, user, { skipAccess: true });
  const env = await servingEnvironment(rel.projectId, currentEnvironment());
  if (env) {
    await prisma.environment.update({ where: { id: env.id }, data: { releaseId: created.id } });
    await (await import('../services/governance.service.js')).audit(rel.projectId, user, 'environment.pin', 'environment', env.id, { environment: env.name, release: created.name, releaseId: created.id, from: env.releaseId, ...said({ rolledBackTo: rel.name, note: why, requestedBy: o.requestedBy, approvedBy: o.approvedBy }) });
  }
  return { release: created, applied: res.applied.length, keptLive: res.keptLive };
}

// ---------------------------------------------------------------------------------------------- live parameters
const tuner = async (projectId: string, user: AuthUser) => {
  const p = await assertProjectAccess(projectId, user);
  const r = await (await import('../services/access.service.js')).can(user, 'live_params', 'propose', { workspaceId: p.workspaceId, projectId: p.id });
  if (!r.allowed) throw new ForbiddenError(`You cannot propose changes to live settings: ${r.reason}`);
  await (await import('../services/access.service.js')).assertCapable(user, 'edit_live_params', { area: 'live_params', workspaceId: p.workspaceId, projectId: p.id });
  return p;
};

export async function liveParams(projectId: string, user: AuthUser) {
  const p = await assertProjectAccess(projectId, user);
  const { list } = await import('./product-settings.js');
  const sheet = await list(p.id, user);
  const asked = await prisma.reviewRequest.findMany({ where: { projectId: p.id, targetType: 'param_change' }, orderBy: { createdAt: 'desc' }, take: 100 });
  const audit = await prisma.auditLog.findMany({ where: { workspaceId: p.workspaceId, resource: 'live_param', resourceId: p.id }, orderBy: { createdAt: 'desc' }, take: 100, include: { user: { select: { email: true, name: true } } } });
  // the release or the person behind a value that did not come from a request
  const past = await prisma.auditLog.findMany({ where: { workspaceId: p.workspaceId, OR: [{ resource: 'setting', resourceId: { in: sheet.rows.map((r: any) => r.id) } }, { action: 'bundle.import', resourceId: p.id }] }, orderBy: { createdAt: 'desc' }, take: 300, include: { user: { select: { email: true, name: true } } } });
  // a row may hold values of products this person does not see in the sheet
  const may = await (await import('../services/view.js')).mayViewProducts(p.id, user);
  const changesSeen = (l: any) => (Array.isArray(l) ? l.filter((c: any) => !c?.product || may(String(c.product))) : l);
  const valuesSeen = (v: any) => (v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => may(k))) : v);
  const history = past.map(a => { const d: any = a.details || {}; return { action: a.action, at: a.createdAt, by: a.user?.email || a.user?.name || null, settingId: a.resourceId, details: a.action === 'bundle.import'
    ? { release: d.source?.release ?? null, environment: d.source?.environment ?? null, product: d.source?.product ?? null, items: (d.items || []).filter((x: any) => String(x).startsWith('productSettings:')), keptLive: changesSeen(d.keptLive) } : { changes: changesSeen(d.changes), values: valuesSeen(d.values) } }; });
  // the same for the requests and their lines in the trail; whoever asked for one, and whoever may decide it, sees all of it
  const { askedBy } = await import('../services/governance.service.js'); const rights = await (await import('./teams.js')).rightsFor([p], user); const whole = new Set<string>();
  const decides = (l: any[]) => { const of = Array.from(new Set(l.map(c => String(c?.product || '')).filter(Boolean)));
    return of.every(product => rights.can(p.id, 'live_params', 'approve', { product })) || rights.can(p.id, 'live_params', 'validate', { product: of.length === 1 ? of[0] : null }); };
  const partOf = (l: any, own: boolean): any[] | null => { const seen = changesSeen(l); return !Array.isArray(l) || seen.length === l.length || own || decides(l) ? null : seen; };   // null = all of it
  const requests = asked.flatMap((r): any[] => {
    const s: any = r.snapshot || {}; const part = partOf(s.changes, askedBy(r, user)); if (!part) { whole.add(r.id); return [r]; }
    // what people wrote on it, and the steps it names, may be about the other products
    const e: any = r.evidence; const topics = Array.isArray(e?.topics) ? e.topics.filter((t: any) => t.product && may(String(t.product))) : null;
    return part.length ? [{ ...r, title: titleOf(part), note: null, decisionNote: null, signOffNote: null, snapshot: { ...s, changes: part }, evidence: topics && { changes: changesSeen(e.changes), topics, notPerformed: [], regressions: regressionsIn(topics) } }] : [];
  });
  const trail = audit.flatMap(a => { const d: any = a.details ?? null; const part = partOf(d?.changes, a.userId === user.userId || whole.has(d?.request)); return part && !part.length ? [] : [{ at: a.createdAt, action: a.action, by: a.user?.email || a.user?.name || null, details: part ? { ...d, changes: part } : d }]; });
  return { environment: currentEnvironment(), products: sheet.products, rows: sheet.rows, requests, history, audit: trail };
}

export async function markTunable(data: { projectId: string; ids: string[]; tunable: boolean }, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user, 'admin'); await assertNotFrozen(p.id, user);
  const { keepLive } = await import('./product-live.js'); await keepLive(p.id);
  await prisma.productSetting.updateMany({ where: { projectId: p.id, id: { in: data.ids || [] } }, data: { tunable: !!data.tunable } as any });
  await keepLive(p.id);                                                        // the approved copies follow the mark
  await logParam(p.id, user, 'live_param.tunable', { ids: data.ids || [], tunable: !!data.tunable });
  return liveParams(p.id, user);
}

type Change = { settingId: string; product: string; to: any };
const titleOf = (changes: any[]) => changes.map(c => `${c.name} · ${c.product}: ${c.from ?? '—'} → ${c.to}`).join('; ').slice(0, 300);
const regressionsIn = (topics: any[]): number => topics.reduce((n, t) => n + (t.changed || []).filter((c: any) => c.before && !c.after).length, 0);
async function resolveChanges(projectId: string, changes: Change[]) {
  if (!Array.isArray(changes) || !changes.length) throw new ValidationError('Change at least one value');
  const rows = await prisma.productSetting.findMany({ where: { projectId, deletedAt: null } });
  return changes.map(c => {
    const r = rows.find(x => x.id === c.settingId); if (!r) throw new NotFoundError('Setting');
    if (!(r as any).tunable) throw new ForbiddenError(`${r.name} is not a live setting`);
    const s = String(c.to ?? '').trim(); const n = Number(s.replace(/,/g, '')); if (!s) throw new ValidationError(`${r.name}: give a value`);
    return { settingId: r.id, name: r.name, product: c.product, from: (r.values as any)?.[c.product] ?? null, to: isNaN(n) ? s : n };
  });
}

/** Topic tests now and with the proposed values: which cases change result. It says the value of today, so it is for products the person may view. */
export async function impact(data: { projectId: string; changes: Change[] }, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user);
  const changes = await resolveChanges(p.id, data.changes); const may = await (await import('../services/view.js')).mayViewProducts(p.id, user);
  if (changes.some(c => !may(c.product))) throw new ForbiddenError('Your team cannot view this product');
  const over: Record<string, Record<string, any>> = {};
  for (const c of changes) (over[c.name.toLowerCase()] ||= {})[c.product] = c.to;
  const { dryRunTopic } = await import('./testing.js');
  const { settingOverrides } = await import('./product-settings.js');
  const products = Array.from(new Set(changes.map(c => c.product)));
  const topics = (await prisma.topic.findMany({ where: { projectId: p.id, deletedAt: null, OR: [{ product: { in: products } }, { product: null }] } })).filter(t => may(t.product ?? ''));
  const out = []; const { rehearse } = await import('./reach-out.js'); const left = new Set<string>();   // only looking: no step writes or sends
  for (const t of topics) {
    const before = await rehearse(left, () => dryRunTopic(t.id, {}));
    if (!before.length) continue;
    const after = await rehearse(left, () => settingOverrides.run(over, () => dryRunTopic(t.id, {})));
    const cases = before.map((b, i) => ({ name: b.name, before: b.pass, after: after[i]?.pass, resultBefore: b.result, resultAfter: after[i]?.result, changed: JSON.stringify(b.result) !== JSON.stringify(after[i]?.result) || b.pass !== after[i]?.pass }));
    out.push({ topic: t.name, product: t.product, total: cases.length, passedBefore: cases.filter(c => c.before).length, passedAfter: cases.filter(c => c.after).length, changed: cases.filter(c => c.changed) });
  }
  return { changes, topics: out, notPerformed: [...left], regressions: regressionsIn(out) };
}

export async function requestChange(data: { projectId: string; changes: Change[]; effectiveAt?: string; note?: string }, user: AuthUser) {
  const p = await tuner(data.projectId, user);
  const changes = await resolveChanges(p.id, data.changes);
  // a team of some products proposes for those only
  for (const product of new Set(changes.map(c => c.product).filter(Boolean))) await (await import('../services/access.service.js')).assertCan(user, 'live_params', 'propose', { workspaceId: p.workspaceId, projectId: p.id, product });
  const at = parseWhen(data.effectiveAt) ?? new Date();
  const evidence = await impact({ projectId: p.id, changes: data.changes }, user).catch(e => ({ error: String(e?.message || e) }));
  const r = await prisma.reviewRequest.create({ data: { projectId: p.id, targetType: 'param_change', targetId: p.id, title: titleOf(changes), submittedBy: user.email || user.userId, submittedById: user.userId, note: data.note, evidence: evidence as any, snapshot: { changes, effectiveAt: at.toISOString(), applied: false } as any } });
  await logParam(p.id, user, 'live_param.request', { request: r.id, changes, effectiveAt: at.toISOString() });
  return r;
}

// the audit trail of live parameters (audit_logs: resource live_param, resourceId = project)
async function paramEntry(projectId: string, user: AuthUser | { email?: string | null }, action: string) {
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } }); if (!p) return null;
  let userId = (user as any).userId as string | undefined;
  if (!userId || userId === '__system__') userId = (await prisma.user.findFirst({ where: { email: String((user as any).email || '') } }))?.id;
  if (!userId) return null;
  const by = userId, teams = await (await import('../services/access.service.js')).teamNames(p.workspaceId, { userId: by, email: '' }).catch(() => []);
  return (meta: any) => ({ workspaceId: p.workspaceId, userId: by, action, resource: 'live_param', resourceId: projectId, details: { projectId, ...(teams.length ? { teams } : {}), ...meta } });
}
async function logParam(projectId: string, user: AuthUser | { email?: string | null }, action: string, meta: any) {
  const entry = await paramEntry(projectId, user, action); if (entry) await prisma.auditLog.create({ data: entry(meta) }).catch(() => {});
}

/** Put approved changes live once their effective time has come. Called on approval and every minute. One request that cannot be carried
 *  out does not hold up the others; it is tried again the next minute. On approval (`onlyId`, `approver`) the approver is told. In a
 *  project that is frozen a change waits, and is made at the first look after the freeze. */
export async function applyDueChanges(onlyId?: string, approver?: AuthUser) {
  const due = await prisma.reviewRequest.findMany({ where: { targetType: 'param_change', status: 'APPROVED', ...(onlyId ? { id: onlyId } : {}) } });
  let n = 0;
  for (const r of dueInOrder(due)) {
    try {
      const freeze = await frozenChange(r, approver);
      if (freeze) { if (await markWaiting(r.id, freeze.to)) await logParam(r.projectId, { email: r.reviewedBy }, 'live_param.waits', { request: r.id, changes: (r.snapshot as any)?.changes, until: freeze.to, reason: freeze.reason }); continue; }
      const entry = await paramEntry(r.projectId, { email: r.reviewedBy }, 'live_param.apply');
      const made = await carryOutDue(r.id, entry && (m => entry({ request: r.id, changes: m.changes, ...(m.skipped.length && { skipped: m.skipped }), approvedBy: r.reviewedBy, requestedBy: r.submittedBy })));
      const { invalidateArtifacts } = await import('./runner.js'); invalidateArtifacts();   // also when another copy of the server made it
      if (made) n++;
    } catch (e: any) {
      if (onlyId) throw e;
      console.error('[live settings]', r.id, 'not applied', e?.message || e);
    }
  }
  return n;
}
let timer: NodeJS.Timeout | null = null;
export function startLiveParamScheduler() { if (timer) return; timer = setInterval(() => { applyDueChanges().catch(() => {}); }, 60_000); timer.unref?.(); }

// ---------------------------------------------------------------------------------------------- CI
/** Check a bundle without writing: shape, references between objects, and what it would change. */
export async function validate(projectId: string | undefined, bundle: Bundle, user: AuthUser) {
  const problems: string[] = [];
  const P = bundle.parts;
  const topics = new Set((P.topics || []).map(t => t.key)); const flows = new Set((P.flows || []).map(f => f.key));
  const sets = new Set((P.valueSets || []).map(v => v.key));
  for (const r of P.rules || []) { if (!r.type) problems.push(`rules/${r.key}: no type`); if (r.topic && P.topics && !topics.has(r.topic)) problems.push(`rules/${r.key}: product "${r.topic}" is not in the bundle`); }
  for (const w of P.words || []) if (w.valueSet && P.valueSets && !sets.has(w.valueSet)) problems.push(`words/${w.key}: value set "${w.valueSet}" is not in the bundle`);
  for (const s of P.apis || []) { if (!s.basePath) problems.push(`apis/${s.key}: no base path`); for (const o of s.operations || []) if (o.flow && P.flows && !flows.has(o.flow)) problems.push(`apis/${s.key}: ${o.method} ${o.path} uses flow "${o.flow}" that is not in the bundle`); }
  for (const c of P.testCases || []) if (!Array.isArray(c.expectations) || !c.expectations.length) problems.push(`testCases/${c.key}: no expectations`);
  const preview = projectId ? await previewImport(projectId, bundle, user) : null;
  return { ok: !problems.length, problems, preview: preview ? preview.summary : null };
}

/** Run every test case of a project; fails when a case fails, or (failOn: regressions) only when a case that passed before fails now. */
export async function runSuites(projectId: string, user: AuthUser, failOn: 'any' | 'regressions' = 'any') {
  const p = await assertProjectAccess(projectId, user);
  const { runCase } = await import('./testing.js');
  // an archived rule or flow is in no release: its own cases neither count as passed nor hold one up
  const away = { where: { projectId: p.id, status: 'ARCHIVED' as any }, select: { id: true } }; const gone = new Set((await Promise.all([prisma.rule.findMany(away), prisma.flow.findMany(away)])).flat().map(x => x.id));
  const cases = (await prisma.testCase.findMany({ where: { projectId: p.id, deletedAt: null } })).filter(c => !gone.has(String(c.targetId)) && !gone.has(String(c.ruleId)));
  const results = [];
  for (const c of cases) { const before = c.lastStatus; const r = await runCase(c.id, user).catch((e: any) => ({ id: c.id, name: c.name, pass: false, error: String(e?.message || e) } as any)); results.push({ id: c.id, name: c.name, targetType: c.targetType, pass: r.pass, before, regression: before === 'PASS' && !r.pass }); }
  const failed = results.filter(r => !r.pass); const regressions = results.filter(r => r.regression);
  return { total: results.length, passed: results.length - failed.length, failed: failed.length, regressions: regressions.length, ok: failOn === 'regressions' ? !regressions.length : !failed.length, results: results.filter(r => !r.pass) };
}

/**
 * Promote a release to the next environment of this installation's chain. In this environment: tests must pass and
 * the release is pinned to the environment named `to`. The target installation imports the same bundle
 * (POST /platform/ops/import with publish), so each environment keeps its own database.
 */
export async function promote(data: { releaseId: string; to: string; note?: string }, user: AuthUser) {
  const rel = await prisma.release.findUnique({ where: { id: data.releaseId } }); if (!rel) throw new NotFoundError('Release');
  await assertProjectReleaser(rel.projectId, user, rel.manifest);
  const path = await pathOf(rel.projectId);
  if (!path.length) throw new ValidationError('Set up the promotion path first (Release Center)');
  const want = String(data.to || ''); const i = placeOf(path, { name: want, slug: want });
  if (i < 0) throw new ValidationError(`Promote to ${path.map(s => s.name).join(', ')}`);
  const env = (await prisma.environment.findMany({ where: { projectId: rel.projectId } })).find(e => placeOf(path, e) === i); const at = env || { name: path[i].name, slug: path[i].name };
  // a stage ticked Approval: the move is asked for, and happens when somebody else approves it
  if (rel.status !== 'REVOKED' && await moveWaits(rel, at)) {
    const q = await (await import('../services/governance.service.js')).submit({ targetType: 'release_promote', targetId: rel.id, to: path[i].name, note: noteOf(data.note) ?? undefined }, user);
    return { release: rel.name, environment: path[i].name.toUpperCase(), review: q.id, tests: (q.evidence as any)?.tests ?? { total: 0, passed: 0 } };
  }
  const { tests, checks } = await assertReleaseMove(rel, at, user);
  return { ...(await place(rel, path[i], env, user, said({ note: noteOf(data.note), checks }))), review: null, tests: { total: tests!.total, passed: tests!.passed } };
}
