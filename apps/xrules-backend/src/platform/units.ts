// Release units: each part of a project ships and rolls back on its own.
//   product      a product (topics with the same product) and the rules inside it
//   scorecard    a rule marked as a scorecard (type SCORECARD or tag "unit:scorecard"); products read its outputs
//   model        a model and its published version
//   shared_rule  a library item; each product that uses it adopts a new version with its own release
//   api_rule     a rule outside any product, called on its own
//   integration  an API spec with its operations' flows, or a flow outside any product
// A unit release is immutable: content + pinned versions of what it uses + its contract + the environment keys it needs,
// with a sha-256 checksum and an HMAC signature. In-app environments (QA / UAT / PROD records) pin one release per unit,
// with history for rollback, an optional canary share, a scheduled time, a smoke test and a 30-minute watch.
// Environment-specific values (URLs, databases, split shares, secrets) live in each environment, never in a release.
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import { prisma } from '../config/database.js';
import { AppError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEditItem, assertProjectAccess, assertView } from '../services/_access.js';
import { assertReleaser, assertStageOpen, assertUnitReady, pathOf, placeOf } from './promotion.js';
import type { AuthUser } from '../middleware/auth.js';
import { pickArm } from '../services/split.js';
import { sameOrganization } from './scope.js';
import { localStamp } from '../utils/stamp';
import { NotPublishedError, REFUSALS } from './served.js';
import { liveVersionOf } from '../services/live-version.js';
import { reviewRequired, rollbackChanges } from '../services/governance.service.js';
import { noteOf, said } from './move-notes.js';
import { assertPlanStands, assertStillAhead, plannedAt, replacePlan, tellOfUnit, tooLate, type Waiting } from './go-live-plan.js';
import { servingEnvironment } from './serving-env.js';
import { withoutDecisions } from './decision-cases.js';
import { assertNotFrozen, frozenFor, frozenOn, frozenText } from '../services/freeze.js';

const who = (u: AuthUser) => u.email || u.userId;
export const UNIT_KINDS = ['product', 'scorecard', 'model', 'shared_rule', 'api_rule', 'integration'] as const;
export type UnitKind = typeof UNIT_KINDS[number];
const KIND_LABEL: Record<UnitKind, string> = { product: 'Product', scorecard: 'Scorecard', model: 'Model', shared_rule: 'Shared rule', api_rule: 'API rule', integration: 'Integration' };
const AREA: Record<UnitKind, string> = { product: 'products', scorecard: 'models', model: 'models', shared_rule: 'shared_rules', api_rule: 'products', integration: 'integration' };
const parseUnit = (u: string) => { const i = String(u || '').indexOf(':'); const kind = String(u).slice(0, i) as UnitKind; const key = String(u).slice(i + 1); if (i < 1 || !UNIT_KINDS.includes(kind) || !key) throw new ValidationError(`Unit "${u}": use kind:key with kind ${UNIT_KINDS.join(', ')}`); return { kind, key, id: `${kind}:${key}` }; };

// ---------------------------------------------------------------------------------------------- canonical, checksum, signature
function canon(o: any): any { if (o === null || typeof o !== 'object') return o; if (Array.isArray(o)) return o.map(canon); return Object.fromEntries(Object.keys(o).sort().filter(k => o[k] !== undefined).map(k => [k, canon(o[k])])); }
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const checksumOf = (content: any) => sha(JSON.stringify(canon(content)));
// the signing key is a secret of the installation (k8s secret XRULES_SIGNING_KEY); without it, a key derived from the JWT secret
function signingKey() { const k = process.env.XRULES_SIGNING_KEY || (process.env.JWT_SECRET ? sha(`xrules-sign|${process.env.JWT_SECRET}`) : ''); if (!k) throw new ValidationError('No signing key: set XRULES_SIGNING_KEY'); return k; }
const keyId = () => sha(signingKey()).slice(0, 12);
const sign = (checksum: string) => crypto.createHmac('sha256', signingKey()).update(checksum).digest('hex');

// ---------------------------------------------------------------------------------------------- permissions
// releasing, putting live, importing and rolling back a unit is the release right (a team of some products: those only);
// approving is decided in the unit's own area and product, by the same rule as every other request (governance.decide)
const productOfUnit = (u: { kind: UnitKind; key: string }) => (u.kind === 'product' ? u.key : null);
const mustRelease = (user: AuthUser, projectId: string, u: { kind: UnitKind; key: string }) => assertReleaser(projectId, user, productOfUnit(u));

/**
 * May this person approve this request on a unit, and can it still go live? Asked before the request is marked approved
 * (governance.decide) and again when it is applied, so an approval never fails for rights afterwards.
 */
export async function assertDecidable(review: any, approver: AuthUser) {
  const { areaOf, assertCan } = await import('../services/access.service.js'); const s: any = review.snapshot || {};
  const ar = await areaOf(review.targetType, review.targetId, s);
  await assertCan(approver, ar.area, 'approve', { ...ar, projectId: review.projectId });
  if (review.targetType !== 'unit_activate') return;
  const r = await prisma.release.findUnique({ where: { id: s.releaseId } }); const e = await prisma.environment.findUnique({ where: { id: s.env } });
  if (!r || !e) throw new NotFoundError('Release or environment');
  assertStillAhead(s.at);
  // the approver need not be a promoter (the person who asked was), but the order and the freeze days hold until it goes live
  await assertPathOrder(r, s.unit, e, approver, s.at ? new Date(s.at) : null, true);
  await assertUnitReady(r, e, { cases: false });
  const check = await checkCompatibility(r.projectId, r, e); if (!check.ok) throw new ValidationError(`Blocked: ${check.blockers.join('; ')}`);
}

// ---------------------------------------------------------------------------------------------- reading rules
const linesKey = (type: string) => (String(type).toUpperCase() === 'FORMULA' || String(type).toUpperCase() === 'SCORECARD' ? 'lines' : 'rules');
const linesOf = (type: string, def: any): any[] => { const k = linesKey(type); const a = def?.[k] ?? def?.lines ?? def?.rules; return Array.isArray(a) ? a : []; };
const WORD = /[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/g;
const STOP = new Set(['IF', 'AND', 'OR', 'NOT', 'ITEM', 'CONTAINS', 'MIN', 'MAX', 'SUM', 'ROUND', 'TRUE', 'FALSE', 'LN', 'EXP', 'ABS', 'ISBLANK', 'ASSIGN', 'COUNT', 'ANY', 'EVERY', 'LEN']);
/** words a rule reads */
function readsOf(r: { type: string; definition: any }): Set<string> {
  const out = new Set<string>(); const def = r.definition || {};
  const scan = (s: any) => { if (typeof s !== 'string') return; for (const m of s.replace(/"[^"]*"/g, ' ').match(WORD) || []) if (!STOP.has(m.toUpperCase())) out.add(m); };
  for (const l of linesOf(r.type, def)) { scan(l?.expr); if (Array.isArray(l?.seq)) l.seq.forEach((x: any) => out.add(String(x))); }
  for (const i of def.inputs || []) if (i?.name) out.add(String(i.name));
  return out;
}
/** words a rule works out */
function writesOf(r: { type: string; definition: any }): string[] {
  const def = r.definition || {};
  const out = linesOf(r.type, def).map(l => l?.name).filter(Boolean).map(String);
  for (const o of def.outputs || []) if (o?.name) out.push(String(o.name));
  return Array.from(new Set(out));
}
// a rule of the product that the release does not hold: it has no lines, and a served run leaves the step out
const emptyDef = (type: string) => ({ [linesKey(type)]: [], __notInRelease: true });
const isScorecard = (r: any) => String(r.type).toUpperCase() === 'SCORECARD' || (r.tags || []).includes('unit:scorecard');
const isApiRule = (r: any) => (r.tags || []).includes('unit:api');

// ---------------------------------------------------------------------------------------------- discovery
async function projectParts(projectId: string) {
  const [topics, rules, flows, models, specs] = await Promise.all([
    prisma.topic.findMany({ where: { projectId, deletedAt: null }, orderBy: { createdAt: 'asc' } }),
    prisma.rule.findMany({ where: { projectId, status: { not: 'ARCHIVED' as any } }, orderBy: { createdAt: 'asc' } }),
    prisma.flow.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } }),
    prisma.model.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } }),
    prisma.apiSpec.findMany({ where: { projectId }, include: { operations: true }, orderBy: { name: 'asc' } }),
  ]);
  return { topics, rules, flows, models, specs };
}
const productOf = (t: { product: string | null; name: string }) => t.product || t.name;

export async function discover(projectId: string) {
  const P = await projectParts(projectId);
  const units: { id: string; kind: UnitKind; key: string; name: string; parts: { topics?: string[]; rules?: string[]; flows?: string[]; models?: string[]; specs?: string[] } }[] = [];
  const add = (kind: UnitKind, key: string, name: string, parts: any) => { const id = `${kind}:${key}`; const hit = units.find(u => u.id === id); if (hit) { for (const k of Object.keys(parts)) (hit.parts as any)[k] = [...((hit.parts as any)[k] || []), ...parts[k]]; } else units.push({ id, kind, key, name, parts }); };
  const topicProduct = new Map(P.topics.map(t => [t.id, productOf(t)]));
  for (const t of P.topics) add('product', productOf(t), productOf(t), { topics: [t.id], rules: [], flows: [] });
  for (const r of P.rules) {
    if (r.library) add('shared_rule', r.slug, r.name, { rules: [r.id] });
    else if (isScorecard(r)) add('scorecard', r.slug, r.name, { rules: [r.id] });
    else if (r.topicId && topicProduct.has(r.topicId) && !isApiRule(r)) add('product', topicProduct.get(r.topicId)!, topicProduct.get(r.topicId)!, { rules: [r.id] });
    else add('api_rule', r.slug, r.name, { rules: [r.id] });
  }
  const inSpec = new Set(P.specs.flatMap(s => s.operations.map(o => o.flowId)));
  for (const s of P.specs) add('integration', s.slug, s.name, { specs: [s.id], flows: Array.from(new Set(s.operations.map(o => o.flowId))) });
  for (const f of P.flows) {
    if (f.topicId && topicProduct.has(f.topicId)) add('product', topicProduct.get(f.topicId)!, topicProduct.get(f.topicId)!, { flows: [f.id] });
    else if (!inSpec.has(f.id)) add('integration', `flow-${f.slug}`, f.name, { flows: [f.id] });
  }
  for (const m of P.models) add('model', m.slug, m.name, { models: [m.id] });
  return { units, P };
}

/** Who uses what: product → scorecard / shared rule / model; integration → product (topic calls) / API rule. */
/** The units this person follows: all of them for who releases, else the ones of an area (and product) they may view. */
async function unitsSeen<T extends { kind: UnitKind; key: string }>(projectId: string, units: T[], user: AuthUser): Promise<T[]> {
  const { maySeeAny } = await import('../services/view.js'); if (await maySeeAny(projectId, user, ['release'])) return units;
  const may = await Promise.all(units.map(u => maySeeAny(projectId, user, [AREA[u.kind] as any], { product: productOfUnit(u) })));
  return units.filter((_, i) => may[i]);
}
/** Of these units ("kind:key") of one project, the ones this person may see. */
export async function unitsOpenTo(projectId: string, ids: string[], user: AuthUser): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const known = ids.flatMap(id => { try { return [parseUnit(id)]; } catch { return []; } });
  return new Set((await unitsSeen(projectId, known, user)).map(u => u.id));
}
const between = <E extends { from: string; to: string }>(edges: E[], units: { id: string }[]) => { const ids = new Set(units.map(u => u.id)); return edges.filter(e => ids.has(e.from) && ids.has(e.to)); };
export async function graph(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  const { units: all, P } = await discover(p.id); const units = await unitsSeen(p.id, all, user);
  return { nodes: units.map(u => ({ id: u.id, kind: u.kind, label: KIND_LABEL[u.kind], name: u.name })), edges: between(edgesOf(all, P), units) };
}
function edgesOf(units: Awaited<ReturnType<typeof discover>>['units'], P: Awaited<ReturnType<typeof projectParts>>) {
  const edges: { from: string; to: string; why: string }[] = [];
  const unitOfRule = new Map<string, string>(); for (const u of units) for (const r of u.parts.rules || []) unitOfRule.set(r, u.id);
  const unitOfTopic = new Map<string, string>(); for (const u of units) for (const t of u.parts.topics || []) unitOfTopic.set(t, u.id);
  const rules = new Map(P.rules.map(r => [r.id, r]));
  const scorecards = units.filter(u => u.kind === 'scorecard');
  for (const u of units.filter(x => x.kind === 'product')) {
    const mine = (u.parts.rules || []).map(id => rules.get(id)!).filter(Boolean);
    const topicIds = new Set(u.parts.topics || []);
    for (const r of mine) {
      const ref: any = r.libraryRef; if (ref?.itemId && unitOfRule.has(ref.itemId)) edges.push({ from: u.id, to: unitOfRule.get(ref.itemId)!, why: `${r.name} uses it (${ref.mode}, ${ref.pin === 'latest' ? 'latest' : 'v' + ref.pin})` });
      const s = JSON.stringify(r.definition || {});
      for (const m of P.models) if (s.includes(`"${m.slug}"`) || s.includes(m.id)) edges.push({ from: u.id, to: `model:${m.slug}`, why: `${r.name} calls the model` });
    }
    for (const sc of scorecards) {
      const r = rules.get(sc.parts.rules![0]); if (!r) continue;
      const out = new Set(writesOf(r)); const reads = mine.flatMap(x => Array.from(readsOf(x))).filter(w => out.has(w));
      if ((r.topicId && topicIds.has(r.topicId)) || reads.length) edges.push({ from: u.id, to: sc.id, why: reads.length ? `reads ${Array.from(new Set(reads)).slice(0, 6).join(', ')}` : 'step in the product' });
    }
  }
  for (const u of units.filter(x => x.kind === 'integration')) {
    for (const fid of u.parts.flows || []) {
      const f = P.flows.find(x => x.id === fid); const s = JSON.stringify(f?.graph || {});
      for (const [tid, uid] of unitOfTopic) if (s.includes(tid)) edges.push({ from: u.id, to: uid, why: `${f?.name} calls the product` });
      for (const [rid, uid] of unitOfRule) if (s.includes(rid) && uid.startsWith('api_rule:')) edges.push({ from: u.id, to: uid, why: `${f?.name} calls the rule` });
    }
  }
  const seen = new Set<string>(); return edges.filter(e => { const k = `${e.from}>${e.to}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

// ---------------------------------------------------------------------------------------------- content of a release
async function contentFor(projectId: string, unit: string, opts: { sharedOverride?: { itemId: string; definition: any; version: number } } = {}) {
  const u = parseUnit(unit);
  const { units, P } = await discover(projectId);
  const me = units.find(x => x.id === u.id); if (!me) throw new NotFoundError(`Unit ${u.id}`);
  const rules = new Map(P.rules.map(r => [r.id, r]));
  const caseTargets = [...(me.parts.topics || []).map(id => ['topic', id]), ...(me.parts.rules || []).map(id => ['rule', id])];
  const cases = caseTargets.length ? withoutDecisions(await prisma.testCase.findMany({ where: { projectId, deletedAt: null, OR: caseTargets.map(([t, id]) => ({ targetType: t, targetId: id })) }, orderBy: { name: 'asc' } })) : [];   // a release goes to other installations
  const { materialize } = await import('./library.js');
  const ruleItem = (r: any) => {
    let definition = r.definition; const ref: any = r.libraryRef;
    if (opts.sharedOverride && ref?.itemId === opts.sharedOverride.itemId && ref.mode !== 'own') {
      const t = P.topics.find(x => x.id === r.topicId);
      definition = materialize(r.type, { definition: opts.sharedOverride.definition, version: opts.sharedOverride.version }, ref.mode === 'extend' ? ref.diff : undefined, t ? productOf(t) : '').definition;
    }
    return { id: r.id, key: r.slug, name: r.name, type: r.type, topic: r.topicId, definition, ruleVariables: r.ruleVariables ?? null, inputSchema: r.inputSchema, outputSchema: r.outputSchema, tags: r.tags,
      library: ref?.itemId ? { item: P.rules.find(x => x.id === ref.itemId)?.slug || ref.itemId, mode: ref.mode, version: opts.sharedOverride && ref.itemId === opts.sharedOverride.itemId ? opts.sharedOverride.version : ref.version ?? null } : null };
  };
  const content: any = { unit: u.id, kind: u.kind, key: u.key, name: me.name };
  content.rules = (me.parts.rules || []).map(id => ruleItem(rules.get(id)));
  if (me.parts.topics) content.topics = P.topics.filter(t => me.parts.topics!.includes(t.id)).map(t => ({ id: t.id, name: t.name, product: t.product, shape: t.shape, stages: t.stages, settings: t.settings }));
  if (me.parts.flows) content.flows = P.flows.filter(f => me.parts.flows!.includes(f.id)).map(f => ({ id: f.id, key: f.slug, name: f.name, kind: f.kind, graph: f.graph, inputSchema: f.inputSchema, outputSchema: f.outputSchema }));
  if (me.parts.specs) content.apis = P.specs.filter(s => me.parts.specs!.includes(s.id)).map(s => ({ key: s.slug, name: s.name, basePath: s.basePath, operations: s.operations.map(o => ({ method: o.method, path: o.path, flow: P.flows.find(f => f.id === o.flowId)?.slug || null, requestSchema: o.requestSchema, responseSchema: o.responseSchema })) }));
  if (me.parts.models) content.models = await Promise.all(P.models.filter(m => me.parts.models!.includes(m.id)).map(async m => ({ key: m.slug, name: m.name, type: m.type, config: m.config,
    version: (await prisma.modelVersion.findFirst({ where: { modelId: m.id, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, select: { version: true } }))?.version ?? m.version })));
  content.cases = cases.map(c => ({ name: c.name, targetType: c.targetType, target: c.targetType === 'topic' ? P.topics.find(t => t.id === c.targetId)?.name : rules.get(c.targetId || '')?.slug, input: c.input, expectations: c.expectations }));
  if (u.kind === 'product') {
    const vals = await prisma.productSetting.findMany({ where: { projectId, deletedAt: null } });
    content.settings = vals.map(s => ({ name: s.name, tunable: !!(s as any).tunable, value: ((s.values as any) || {})[u.key] ?? null })).filter(s => s.value !== null);
  }
  // pins: exact versions of what this unit uses
  const edges = edgesOf(units, P).filter(e => e.from === u.id);
  const pins: any[] = [];
  for (const e of edges) {
    const dep = units.find(x => x.id === e.to); if (!dep) continue;
    const pin: any = { unit: dep.id, why: e.why };
    if (dep.kind === 'shared_rule') { const users = content.rules.filter((r: any) => r.library?.item === dep.key); pin.version = users[0]?.library?.version ?? null; }
    if (dep.kind === 'scorecard') { const r = rules.get(dep.parts.rules![0])!; const out = new Set(writesOf(r)); pin.needs = Array.from(new Set(content.rules.flatMap((x: any) => Array.from(readsOf(x))).filter((w: string) => out.has(w)))).sort(); pin.version = r.version;
      // the scorecard ships on its own: it is not part of this product's logic
      content.rules = content.rules.filter((x: any) => x.id !== r.id); }
    if (dep.kind === 'model') pin.version = (content.models || []).find((m: any) => m.key === dep.key)?.version ?? null;
    pins.push(pin);
  }
  // contract: what callers send and get back
  const all = content.rules as any[];
  const written = new Set(all.flatMap(writesOf));
  const reads = Array.from(new Set(all.flatMap(r => Array.from(readsOf(r))))).filter(w => !written.has(w) && w.includes('.')).sort();
  const outputs = u.kind === 'product' ? Array.from(new Set((content.topics || []).flatMap((t: any) => Object.values(t.settings?.outputs || {})).map(String).concat(['decision', 'outcome', 'reasons']))).sort() : Array.from(written).sort();
  content.contract = { inputs: reads, outputs };
  content.connections = Array.from(new Set((content.flows || []).flatMap((f: any) => (JSON.stringify(f.graph || {}).match(/"connection(?:Slug|Id)?"\s*:\s*"([^"]+)"/g) || []).map(s => s.replace(/.*:\s*"/, '').replace(/"$/, ''))))).sort();
  content.pins = pins.map(x => ({ unit: x.unit }));
  return { content, pins, me };
}

// ---------------------------------------------------------------------------------------------- diff
const bare = (l: any) => { if (!l || typeof l !== 'object') return l; const { id, ...rest } = l; return rest; };
function lineLabel(type: string, l: any) { return l?.name ? String(l.name) : Array.isArray(l?.inputs) ? `when ${l.inputs.filter(Boolean).join(', ') || 'any'}` : ''; }
/** what changed between two releases of a unit, line by line: "credit line, line 7 (approve_n): expr …" */
export function diffContent(a: any | null, b: any) {
  const out: { object: string; name: string; line?: number; label?: string; change: 'added' | 'removed' | 'changed'; from?: any; to?: any }[] = [];
  const pa = new Map(((a?.rules) || []).map((r: any) => [r.key, r])); const pb = new Map(((b?.rules) || []).map((r: any) => [r.key, r]));
  for (const [key, r] of pb as Map<string, any>) {
    const o: any = pa.get(key);
    if (!o) { out.push({ object: 'rule', name: r.name, change: 'added' }); continue; }
    const la = linesOf(o.type, o.definition), lb = linesOf(r.type, r.definition);
    for (let i = 0; i < Math.max(la.length, lb.length); i++) {
      const x = la[i], y = lb[i];
      if (x && !y) out.push({ object: 'rule', name: r.name, line: i + 1, label: lineLabel(o.type, x), change: 'removed', from: bare(x) });
      else if (!x && y) out.push({ object: 'rule', name: r.name, line: i + 1, label: lineLabel(r.type, y), change: 'added', to: bare(y) });
      else if (JSON.stringify(canon(bare(x))) !== JSON.stringify(canon(bare(y)))) {
        const fx = bare(x), fy = bare(y); const fields = Array.from(new Set([...Object.keys(fx || {}), ...Object.keys(fy || {})])).filter(k => JSON.stringify(fx?.[k]) !== JSON.stringify(fy?.[k]));
        out.push({ object: 'rule', name: r.name, line: i + 1, label: lineLabel(r.type, y), change: 'changed', from: Object.fromEntries(fields.map(k => [k, fx?.[k]])), to: Object.fromEntries(fields.map(k => [k, fy?.[k]])) });
      }
    }
    const rest = (d: any) => { const { lines: _l, rules: _r, ...x } = d || {}; return JSON.stringify(canon(x)); };
    if (rest(o.definition) !== rest(r.definition)) out.push({ object: 'rule', name: r.name, change: 'changed', label: 'settings of the rule' });
    if (JSON.stringify(o.library) !== JSON.stringify(r.library) && r.library) out.push({ object: 'rule', name: r.name, change: 'changed', label: `shared ${r.library.item}`, from: o.library?.version ?? null, to: r.library.version });
  }
  for (const [key, o] of pa as Map<string, any>) if (!pb.has(key)) out.push({ object: 'rule', name: o.name, change: 'removed' });
  const simple = (kind: string, xs: any[] = [], ys: any[] = [], k = 'key') => {
    const ma = new Map(xs.map(x => [x[k] ?? x.name, x])); const mb = new Map(ys.map(x => [x[k] ?? x.name, x]));
    for (const [n, y] of mb) { const x = ma.get(n); if (!x) out.push({ object: kind, name: String(n), change: 'added' }); else if (JSON.stringify(canon(x)) !== JSON.stringify(canon(y))) out.push({ object: kind, name: String(n), change: 'changed' }); }
    for (const n of ma.keys()) if (!mb.has(n)) out.push({ object: kind, name: String(n), change: 'removed' });
  };
  simple('setting', a?.settings, b?.settings, 'name'); simple('flow', a?.flows, b?.flows); simple('API', a?.apis, b?.apis); simple('model', a?.models, b?.models);
  simple('step layout', (a?.topics || []).map((t: any) => ({ name: t.name, stages: t.stages, settings: t.settings })), (b?.topics || []).map((t: any) => ({ name: t.name, stages: t.stages, settings: t.settings })), 'name');
  const ca = a?.contract, cb = b?.contract;
  if (ca && cb) {
    for (const w of cb.inputs) if (!ca.inputs.includes(w)) out.push({ object: 'contract', name: `input ${w}`, change: 'added' });
    for (const w of ca.inputs) if (!cb.inputs.includes(w)) out.push({ object: 'contract', name: `input ${w}`, change: 'removed' });
    for (const w of ca.outputs) if (!cb.outputs.includes(w)) out.push({ object: 'contract', name: `output ${w}`, change: 'removed' });
    for (const w of cb.outputs) if (!ca.outputs.includes(w)) out.push({ object: 'contract', name: `output ${w}`, change: 'added' });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- releases
const rel = (r: any) => { const m = r.manifest || {}; return { id: r.id, name: r.name, description: r.description, status: r.status === 'PUBLISHED' ? 'approved' : r.status === 'DRAFT' ? 'waiting for approval' : 'revoked',
  unit: m.unit, kind: m.kind, key: m.key, version: m.unitVersion, checksum: m.checksum, signature: m.signature ? { keyId: m.keyId } : null, pins: m.pins || [], requiredEnv: m.requiredEnv || [], overridable: m.overridable || [],
  diff: m.diff || [], cases: m.cases || null, imported: m.imported || null, sharedFrom: m.sharedFrom || null, createdBy: m.createdBy, createdAt: r.createdAt }; };
const unitReleases = (projectId: string, unit?: string) => prisma.release.findMany({ where: { projectId, ...(unit ? { manifest: { path: ['unit'], equals: unit } } : { manifest: { path: ['format'], equals: 'xrules-unit-release' } }) }, orderBy: { createdAt: 'desc' } });
const contentOf = (r: any) => (r?.manifest as any)?.content || null;
/** a release named by id, only when it is one of this project */
async function releaseIn(projectId: string, id: string, what = 'Release') { const r = await prisma.release.findFirst({ where: { id: String(id), projectId } }); if (!r) throw new NotFoundError(what); return r; }

/** runtime overrides (rule id → definition) for a product's topics from a release's content; rules of the topic that are not in the release do not run */
async function overridesFrom(projectId: string, content: any, extra: Record<string, any> = {}) {
  const live = await prisma.rule.findMany({ where: { projectId }, select: { id: true, slug: true, type: true, topicId: true } });
  const bySlug = new Map(live.map(r => [r.slug, r]));
  const o: Record<string, any> = {};
  const inRelease = new Set<string>();
  for (const r of content?.rules || []) { const hit = bySlug.get(r.key); if (!hit) throw new ValidationError(`Rule "${r.key}" of the release is not in this project: import its configuration first`); o[hit.id] = r.definition; inRelease.add(hit.id); }
  const topicIds = (content?.topics || []).map((t: any) => t.id);
  // scorecards ship on their own: they run from the environment's scorecard release (extra) or as they are
  const scorecards = new Set((content?.pins || []).filter((x: any) => String(x.unit).startsWith('scorecard:')).map((x: any) => String(x.unit).slice(10)));
  for (const r of live) if (r.topicId && topicIds.includes(r.topicId) && !inRelease.has(r.id) && !extra[r.id] && !scorecards.has(r.slug)) o[r.id] = emptyDef(r.type);
  return { ...o, ...extra };
}
/** rule overrides for running a topic as one release has it (large-scale simulation: any two versions) */
export async function releaseOverrides(projectId: string, releaseId: string) { const r = await releaseIn(projectId, releaseId); const c = contentOf(r); if (!c) throw new NotFoundError('Release'); return { overrides: await overridesFrom(projectId, c), name: r.name }; }
const mainTopic = (content: any) => { const ts = content?.topics || []; return ts.find((t: any) => t.product === content.key && Array.isArray(t.stages) && t.stages.length) || ts.find((t: any) => t.product === content.key) || ts[0] || null; };
/** The topic a release runs. Its content may come from a file, so the topic counts only inside the project's organization. */
async function topicOf(projectId: string, content: any) { const t = mainTopic(content); const hit = t && await prisma.topic.findUnique({ where: { id: String(t.id) }, select: { projectId: true } }); return hit && await sameOrganization(hit.projectId, projectId) ? t : null; }

/** cases of every product a change touches, before and after: which cases change result */
async function caseImpact(projectId: string, topics: { id: string; name: string }[], before: Record<string, any>, after: Record<string, any>, user: AuthUser) {
  const { dryRunTopic } = await import('./testing.js'); const { lookAt } = await import('./reach-out.js');
  const out: any[] = [];
  for (const t of topics) {
    const [a, b] = await lookAt('topic', t.id, projectId, user, new Set(), async () => [await dryRunTopic(t.id, before, user.userId), await dryRunTopic(t.id, after, user.userId)]); if (!a.length) continue;
    const changed = b.map((c, i) => ({ name: c.name, pass: c.pass, wasPass: a[i]?.pass ?? null, result: c.result, was: a[i]?.result })).filter(c => JSON.stringify(c.result) !== JSON.stringify(c.was) || c.pass !== c.wasPass);
    out.push({ topic: t.name, total: b.length, passed: b.filter(c => c.pass).length, passedBefore: a.filter(c => c.pass).length, changed });
  }
  return out;
}

async function scorecardOverrides(projectId: string, env: any | null) {
  // in an environment: each scorecard's active release; without one: the scorecards as they are now
  const o: Record<string, any> = {}; if (!env) return o;
  const pins = (env.overrides as any)?.units || {};
  for (const [unit, pin] of Object.entries<any>(pins)) {
    if (!unit.startsWith('scorecard:') || !pin?.releaseId) continue;
    const r = await prisma.release.findFirst({ where: { id: pin.releaseId, projectId } }); const c = contentOf(r); if (!c) continue;
    const live = await prisma.rule.findFirst({ where: { projectId, slug: c.rules?.[0]?.key } }); if (live) o[live.id] = c.rules[0].definition;
  }
  return o;
}

/** What a product release would change for callers, in the sentences of a request of the product: its steps, settings and values. Reasons, words, lists and the values of other products are not in a release. */
export async function notApprovedYet(topicId: string, product: string): Promise<string[]> {
  const s = await (await import('./product-live.js')).snapshotOfProduct(topicId, true); if (!s.changes.length) return [];
  const out = [s.approved, s.working].flatMap((c: any) => [...(c?.reasons || []).map((r: any) => `Reason ${r.code}`), ...(c?.words || []).map((w: any) => `Data field ${w.term}`), ...(c?.lists || []).map((l: any) => `List ${l.name}`),
    ...(c?.values || []).flatMap((v: any) => Object.keys(v.values || {}).filter(p => p !== product).map(p => `Setting ${v.name} for ${p}:`))]);
  return s.changes.filter((c: string) => !out.some(x => c === x || c.startsWith(x.endsWith(':') ? x : `${x} `) || c.startsWith(`${x}:`)));
}

export async function createRelease(data: { projectId: string; unit: string; note?: string; envKeys?: string[]; overridable?: string[]; sharedFrom?: string }, user: AuthUser) {
  const u = parseUnit(data.unit);
  const p = await mustRelease(user, data.projectId, u);
  let shared: any = undefined;
  if (data.sharedFrom) { const s = await releaseIn(p.id, data.sharedFrom, 'Shared rule release'); const sc = contentOf(s); if (!sc || (s.manifest as any).kind !== 'shared_rule') throw new NotFoundError('Shared rule release');
    const item = await prisma.rule.findFirst({ where: { projectId: p.id, slug: sc.key } }); if (!item) throw new NotFoundError('Library item');
    shared = { itemId: item.id, definition: sc.rules[0].definition, version: (s.manifest as any).unitVersion, releaseId: s.id, name: s.name }; }
  const { content, pins } = await contentFor(p.id, u.id, { sharedOverride: shared });
  const prevRows = await unitReleases(p.id, u.id);
  const prev = prevRows.find(r => r.status === 'PUBLISHED') || prevRows[0] || null;
  const version = ((prevRows[0]?.manifest as any)?.unitVersion || 0) + 1;
  const requiredEnv = Array.from(new Set([...(data.envKeys || []), ...((prev?.manifest as any)?.requiredEnv || []), ...content.connections.map((c: string) => `connection.${c}`)].map(s => String(s).trim()).filter(Boolean))).sort();
  const overridable = Array.from(new Set([...(data.overridable || []), ...((prev?.manifest as any)?.overridable || [])].map(s => String(s).trim()).filter(Boolean))).sort();
  const body = { format: 'xrules-unit-release', unit: u.id, kind: u.kind, key: u.key, unitVersion: version, content, pins, requiredEnv, overridable };
  const checksum = checksumOf(body);
  const diff = diffContent(contentOf(prev), content);
  // re-run cases: products this unit is part of, the previous release against this one
  let cases: any = null;
  try {
    if (u.kind === 'product') {
      const before = prev ? await overridesFrom(p.id, contentOf(prev)) : {};
      const after = await overridesFrom(p.id, content);
      cases = await caseImpact(p.id, content.topics || [], before, after, user);
    } else if (u.kind === 'scorecard' || u.kind === 'shared_rule') {
      const { units, P } = await discover(p.id);
      const users = edgesOf(units, P).filter(e => e.to === u.id).map(e => units.find(x => x.id === e.from)!).filter(Boolean);
      const live = await prisma.rule.findFirst({ where: { projectId: p.id, slug: u.key } });
      const prevDef = contentOf(prev)?.rules?.[0]?.definition;
      if (live && u.kind === 'scorecard') cases = await caseImpact(p.id, users.flatMap(x => (x.parts.topics || []).map(id => ({ id, name: P.topics.find(t => t.id === id)!.name }))), prevDef ? { [live.id]: prevDef } : {}, { [live.id]: content.rules[0].definition }, user);
      if (u.kind === 'shared_rule') cases = users.map(x => ({ product: x.name }));
    }
  } catch (e: any) { cases = { error: String(e?.message || e) }; }
  // it holds the product as it is being worked on: the approver reads what callers do not get yet, as in the request of the product itself
  const changes: string[] = []; if (u.kind === 'product') for (const t of content.topics || []) changes.push(...await notApprovedYet(t.id, u.key));
  const label = `${content.name} r${version}`;
  const manifest = { ...body, checksum, keyId: keyId(), signature: sign(checksum), diff, cases, createdBy: who(user), sharedFrom: shared ? { releaseId: shared.releaseId, name: shared.name, version: shared.version } : null,
    // the release list of the whole project leaves unit releases out (rules/flows lists stay empty)
    rules: [], flows: [], models: [] };
  const r = await prisma.release.create({ data: { projectId: p.id, name: label, description: data.note || null, manifest: manifest as any, status: 'DRAFT', createdById: user.userId } });
  const review = await prisma.reviewRequest.create({ data: { projectId: p.id, targetType: 'unit_release', targetId: r.id, title: `Release ${label}`, submittedBy: who(user), submittedById: user.userId, note: data.note, evidence: { diff, cases, ...(changes.length && { changes }) } as any, snapshot: { unit: u.id, area: AREA[u.kind], checksum, ...(u.kind === 'product' && { changes }) } as any } });
  await audit(p.id, user, 'unit.release.create', r.id, { unit: u.id, version, checksum, review: review.id });
  // a shared rule release tells only the products that use it
  if (u.kind === 'shared_rule') {
    const { units, P } = await discover(p.id);
    const users = edgesOf(units, P).filter(e => e.to === u.id).map(e => e.from);
    await prisma.release.update({ where: { id: r.id }, data: { manifest: { ...manifest, notify: users } as any } });
  }
  return { ...rel(await prisma.release.findUnique({ where: { id: r.id } })), review: review.id };
}

export async function listReleases(projectIdOrSlug: string, user: AuthUser, unit?: string) {
  const p = await assertView(projectIdOrSlug, user, 'release');
  return (await unitReleases(p.id, unit)).map(rel);
}
export async function getRelease(id: string, user: AuthUser) {
  const r = await prisma.release.findUnique({ where: { id } }); if (!r || (r.manifest as any)?.format !== 'xrules-unit-release') throw new NotFoundError('Release');
  await assertView(r.projectId, user, 'release');
  return { ...rel(r), content: contentOf(r) };
}

// ---------------------------------------------------------------------------------------------- environments
async function envOf(projectId: string, env: string) {
  const e = await prisma.environment.findFirst({ where: { projectId, OR: [{ id: env }, { slug: { equals: env, mode: 'insensitive' } }, { name: { equals: env, mode: 'insensitive' } }] } });
  if (!e) throw new NotFoundError(`Environment ${env}`);
  return e;
}
const stateOf = (e: any) => { const o: any = e.overrides || {}; return { units: o.units || {}, values: o.values || {}, ...o }; };
/** Changes the state of an environment as it is at this moment. What somebody else saves in between is read first, never written over:
 *  a smoke run or the reading of figures takes a while, and a go-live made meanwhile stays. `fn` may run again, so it only changes `st`;
 *  false: nothing to save. */
async function changeState<T>(envId: string, fn: (st: any) => T): Promise<T> {
  for (let i = 0; i < 10; i++) {
    const e = await prisma.environment.findUnique({ where: { id: envId } }); if (!e) throw new NotFoundError('Environment');
    const st = stateOf(e); const out = fn(st); if (out === false) return out;
    // a later time with every write, also two within one millisecond
    const { count } = await prisma.environment.updateMany({ where: { id: envId, updatedAt: e.updatedAt }, data: { overrides: st, updatedAt: new Date(Math.max(Date.now(), +new Date(e.updatedAt || 0) + 1)) } });
    if (count) return out;
  }
  throw new AppError('CONFLICT', 'The environment is being changed by someone else: try again', 409);
}
const pinOf = (st: any, unit: string): any => (st.units[unit] ||= { history: [] });

/** Environment values by name; a secret is a reference (env:NAME, k8s:secret/key, vault:path) resolved at run time and never exported or shown. */
export async function envValues(projectId: string, env: string, user: AuthUser) {
  const p = await assertProjectAccess(projectId, user); const e = await envOf(p.id, env); const s = stateOf(e);
  return { environment: e.name, values: Object.entries<any>(s.values).map(([key, v]) => ({ key, value: v.secretRef ? null : v.value ?? null, secretRef: v.secretRef || null, secretSet: v.secretRef ? resolveSecret(v.secretRef) !== undefined : null, override: !!v.override })) };
}
export async function setEnvValues(data: { projectId: string; env: string; values: { key: string; value?: any; secretRef?: string; override?: boolean; remove?: boolean }[] }, user: AuthUser) {
  const p = await assertReleaser(data.projectId, user); const e = await envOf(p.id, data.env);
  // a value is part of what a release is asked (decide), so it waits for the end of a freeze; a reference to a secret is not, and is changed when the secret is
  const now: Record<string, any> = stateOf(e).values; if ((data.values || []).some(v => { const was = now[String(v.key || '').trim()]; return (!v.remove && !v.secretRef) || (was && !was.secretRef); })) await assertNotFrozen(p.id, user);
  await changeState(e.id, s => {
    for (const v of data.values || []) {
      const k = String(v.key || '').trim(); if (!/^[A-Za-z][\w.-]*$/.test(k)) throw new ValidationError(`"${k}" is not a key name (letters, digits, dot)`);
      if (v.remove) { delete s.values[k]; continue; }
      if (v.secretRef && !/^(env|k8s|vault):/.test(v.secretRef)) throw new ValidationError(`${k}: a secret is a reference such as env:NAME, k8s:secret/key or vault:path, never the value`);
      s.values[k] = v.secretRef ? { secretRef: v.secretRef, override: !!v.override } : { value: v.value ?? null, override: !!v.override };
    }
  });
  await audit(p.id, user, 'env.values', e.id, { environment: e.name, keys: (data.values || []).map(v => v.key) });
  return envValues(p.id, e.name, user);
}
function resolveSecret(ref: string): string | undefined {
  const [kind, rest] = [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)];
  if (kind === 'env') return process.env[rest];
  if (kind === 'k8s') { const key = rest.split('/').pop() || ''; return process.env[key.toUpperCase().replace(/[^A-Z0-9]/g, '_')]; } // mounted from the k8s secret as an environment variable
  return undefined; // vault: resolved by the sidecar into env; not readable here
}

/** Can this release go live in that environment without breaking what is live there? */
export async function checkCompatibility(projectId: string, releaseRow: any, env: any) {
  const m: any = releaseRow.manifest; const c = m.content; const s = stateOf(env);
  const blockers: string[] = []; const warnings: string[] = [];
  // environment keys the release needs
  for (const k of m.requiredEnv || []) { const v = s.values[k]; if (!v) blockers.push(`Missing environment value ${k} in ${env.name}`); else if (v.secretRef && resolveSecret(v.secretRef) === undefined && !String(v.secretRef).startsWith('vault:')) warnings.push(`${k}: secret ${v.secretRef} is not set in this installation`); }
  for (const [k, v] of Object.entries<any>(s.values)) if (v.override && !(m.overridable || []).includes(k) && (m.requiredEnv || []).includes(k) === false && k.startsWith(`${m.kind}.`)) blockers.push(`${env.name} overrides ${k}, which this release does not allow`);
  // what this release uses must be there in the environment
  for (const pin of m.pins || []) {
    const active = s.units[pin.unit]?.releaseId ? await prisma.release.findUnique({ where: { id: s.units[pin.unit].releaseId } }) : null;
    if (pin.unit.startsWith('scorecard:')) {
      const outs = active ? new Set(writesOf(contentOf(active).rules[0])) : null;
      if (!outs) { const live = await prisma.rule.findFirst({ where: { projectId, slug: pin.unit.slice(10) } }); if (!live) blockers.push(`${pin.unit} is not in this project`); 
        else if (!(await liveVersionOf(live.id)) && (await reviewRequired(projectId))) blockers.push(`${pin.unit} has no release in ${env.name} and no approved version: approve it first`);
        else warnings.push(`${pin.unit} has no release in ${env.name}: the product runs its latest approved version`); continue; }
      const missing = (pin.needs || []).filter((w: string) => !outs.has(w));
      if (missing.length) blockers.push(`${env.name} runs ${active!.name}, which does not give ${missing.join(', ')} that this release reads`);
    }
    if (pin.unit.startsWith('shared_rule:') && pin.version != null) {
      const item = await prisma.rule.findFirst({ where: { projectId, slug: pin.unit.slice(12) } });
      if (!item) blockers.push(`${pin.unit} is not in this project`);
    }
  }
  // releases of what others use must keep giving what those others read
  if (m.kind === 'scorecard') {
    const outs = new Set(writesOf(c.rules[0]));
    for (const [unit, pin] of Object.entries<any>(s.units)) {
      if (!unit.startsWith('product:') || !pin?.releaseId) continue;
      const pr = await prisma.release.findUnique({ where: { id: pin.releaseId } }); const need = ((pr?.manifest as any)?.pins || []).find((x: any) => x.unit === m.unit)?.needs || [];
      const missing = need.filter((w: string) => !outs.has(w)); if (missing.length) blockers.push(`${pr!.name} live in ${env.name} reads ${missing.join(', ')}, which this scorecard no longer gives`);
    }
  }
  if (m.kind === 'product') {
    const cur = s.units[m.unit]?.releaseId ? await prisma.release.findUnique({ where: { id: s.units[m.unit].releaseId } }) : null;
    const removed = cur ? (contentOf(cur).contract?.outputs || []).filter((o: string) => !(c.contract?.outputs || []).includes(o)) : [];
    const callers = Object.keys(s.units).filter(k => k.startsWith('integration:') && s.units[k]?.releaseId);
    if (removed.length && callers.length) blockers.push(`Removes output ${removed.join(', ')} while ${callers.join(', ')} is live in ${env.name}`);
  }
  if (releaseRow.status !== 'PUBLISHED') blockers.push(`${releaseRow.name} is not approved yet`);
  return { ok: !blockers.length, blockers, warnings };
}

const goesAt = (at: Date | null) => (at && at > new Date() ? at : new Date());
/** Ask to put a release live in an environment (approval by someone else): now or at a time, all calls or a canary share. */
export async function requestActivate(data: { releaseId: string; env: string; at?: string; canaryPercent?: number; autoRollback?: boolean; thresholds?: any; note?: string; skipCheck?: boolean }, user: AuthUser) {
  const r = await prisma.release.findUnique({ where: { id: data.releaseId } }); if (!r || (r.manifest as any)?.format !== 'xrules-unit-release') throw new NotFoundError('Release');
  const m: any = r.manifest; await mustRelease(user, r.projectId, parseUnit(m.unit));
  const e = await envOf(r.projectId, data.env);
  const at = plannedAt(data.at); await assertNotFrozen(r.projectId, user, { on: goesAt(at) });
  await assertPathOrder(r, m.unit, e, user, at);
  const checks = await assertUnitReady(r, e);
  const check = await checkCompatibility(r.projectId, r, e);
  if (!check.ok) throw new ValidationError(`Blocked: ${check.blockers.join('; ')}`);
  const pct = data.canaryPercent != null ? Number(data.canaryPercent) : null; if (pct != null && !(pct > 0 && pct < 100)) throw new ValidationError('Canary share is between 1 and 99 percent');
  const snapshot = { releaseId: r.id, release: r.name, unit: m.unit, area: AREA[m.kind as UnitKind], env: e.id, envName: e.name, at: at?.toISOString() || null, canaryPercent: pct, autoRollback: !!data.autoRollback, thresholds: data.thresholds || null, checksum: m.checksum, ...(checks && { checks }) };
  const review = await prisma.reviewRequest.create({ data: { projectId: r.projectId, targetType: 'unit_activate', targetId: r.id, title: `${r.name} live in ${e.name}${pct ? ` (canary ${pct}%)` : ''}${at ? ` at ${localStamp(at)}` : ''}`, submittedBy: who(user), submittedById: user.userId, note: noteOf(data.note), evidence: { check, diff: m.diff, cases: m.cases, ...(checks && { checks }) } as any, snapshot: snapshot as any } });
  await audit(r.projectId, user, 'unit.activate.request', r.id, snapshot);
  return { review: review.id, check, ...snapshot };
}

/**
 * The organization's promotion path (or the project's own) applies to release units too: a release goes live in a stage
 * only after it is live in the stage before it; a frozen stage refuses (on the day it goes live), and so does a stage whose
 * promoters this person is not one of. Environments not on the path are not ordered. A release from another installation went
 * through its earlier stages there: it waits here only for a stage this project has.
 */
async function assertPathOrder(r: { id: string; name: string; projectId: string; manifest: any }, unit: string, e: { name: string; slug: string }, user: AuthUser, at?: Date | null, anyone = false) {
  const path = await pathOf(r.projectId); const i = placeOf(path, e);
  if (i < 0) return;
  await assertStageOpen(r.projectId, path[i], user, at && at > new Date() ? at : new Date(), anyone);
  if (i === 0) return;
  const pe = (await prisma.environment.findMany({ where: { projectId: r.projectId } })).find(x => placeOf(path, x) === i - 1);
  if (!pe && r.manifest?.imported) return;
  if (!pe) throw new ValidationError(`${r.name} is not live in ${path[i - 1].name} yet: this project has no environment ${path[i - 1].name}. Make it and put the release live there first (promotion path ${path.map(s => s.name).join(' → ')})`);
  if (stateOf(pe).units[unit]?.releaseId !== r.id) throw new ValidationError(`${r.name} is not live in ${pe.name} yet: put it live there first (promotion path ${path.map(s => s.name).join(' → ')})`);
}

/** Promoters and freeze days of a stage, without the order: for what is there already (finish a canary, roll back). */
async function assertOpenHere(projectId: string, e: { name: string; slug: string }, user: AuthUser) {
  const path = await pathOf(projectId); const i = placeOf(path, e); if (i >= 0) await assertStageOpen(projectId, path[i], user);
}

/** Ask to roll one unit back in one environment to the release it ran before (or a named one). Other units are not touched. */
export async function requestRollback(data: { projectId: string; env: string; unit: string; toReleaseId?: string; note?: string }, user: AuthUser) {
  const u = parseUnit(data.unit); const p = await mustRelease(user, data.projectId, u);
  const e = await envOf(p.id, data.env); await assertOpenHere(p.id, e, user); const pin = stateOf(e).units[u.id];
  if (!pin?.releaseId) throw new ValidationError(`${u.id} has nothing live in ${e.name}`);
  const to = data.toReleaseId || (pin.history || []).filter((h: any) => h.releaseId !== pin.releaseId).slice(-1)[0]?.releaseId;
  if (!to) throw new ValidationError(`${u.id} has no earlier release in ${e.name}`);
  const target = await releaseIn(p.id, to); if ((target.manifest as any)?.unit !== u.id) throw new NotFoundError('Release');
  if (target.status !== 'PUBLISHED') throw new ValidationError(`${target.name} is revoked`);
  // back = to a release that ran here; any other one is an activation, with its order and checks
  if (!(pin.history || []).some((h: any) => h.releaseId === to)) throw new ValidationError(`${target.name} never ran in ${e.name}: put it live instead`);
  // what it changes, as it is now: a decided request still shows it
  const snapshot = { unit: u.id, area: AREA[u.kind], env: e.id, envName: e.name, from: pin.releaseId, to: target.id };
  const changes = await rollbackChanges({ targetType: 'unit_rollback', targetId: target.id, projectId: p.id, snapshot }).catch(() => null);
  const review = await prisma.reviewRequest.create({ data: { projectId: p.id, targetType: 'unit_rollback', targetId: target.id, title: `Roll back ${u.id} in ${e.name} to ${target.name}`, submittedBy: who(user), submittedById: user.userId, note: data.note, snapshot: { ...snapshot, ...(changes && { changes }) } as any } });
  await audit(p.id, user, 'unit.rollback.request', target.id, { unit: u.id, env: e.name, from: pin.releaseId });
  return { review: review.id, unit: u.id, env: e.name, to: target.name };
}

/** approvals of unit releases, activations and rollbacks (called from governance.decide) */
export async function onDecision(review: any, approved: boolean, approver: AuthUser) {
  const s: any = review.snapshot || {}; const asked = said({ requestedBy: review.submittedBy, note: noteOf(review.note) });
  if (approved) await assertDecidable(review, approver);
  if (!approved) { if (review.targetType === 'unit_release') await prisma.release.update({ where: { id: review.targetId }, data: { status: 'REVOKED' } }).catch(() => {}); return { applied: false }; }
  if (review.targetType === 'unit_release') { await prisma.release.update({ where: { id: review.targetId }, data: { status: 'PUBLISHED' } }); await audit(review.projectId, approver, 'unit.release.approve', review.targetId, { by: who(approver) }); return { approved: true }; }
  if (review.targetType === 'unit_activate') {
    const r = await prisma.release.findUnique({ where: { id: s.releaseId } }); const e = await prisma.environment.findUnique({ where: { id: s.env } });
    if (!r || !e) throw new NotFoundError('Release or environment');
    if (s.at && new Date(s.at) > new Date()) {
      const by = `${r.name} planned for ${localStamp(new Date(s.at))}`;
      const was = await changeState(e.id, st => { const pin = pinOf(st, s.unit); const gone = replacePlan(pin, { releaseId: r.id, what: by }); pin.scheduled = { ...s, approvedBy: who(approver), approverId: approver.userId, askerId: review.submittedById ?? null, ...asked }; return { gone }; });
      await audit(review.projectId, approver, 'unit.activate.scheduled', r.id, { env: e.name, at: s.at, ...asked }); await replaced(e, s.unit, was.gone, by, approver); return { scheduled: s.at };
    }
    return { activated: await activate(e.id, { ...s, approvedBy: who(approver), ...asked }, approver) };
  }
  if (review.targetType === 'unit_rollback') {
    const e = await prisma.environment.findUnique({ where: { id: s.env } }); if (!e) throw new NotFoundError('Environment');
    return { rolledBack: await switchPin(e.id, s.unit, s.to, approver, 'rollback', { approvedBy: who(approver), ...asked }) };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------- engine slots (zero-downtime switch)
// A slot holds the loaded release of one unit in one environment. Switching builds the new slot first, then swaps the
// reference; calls already running keep the slot they started with and finish on the old release.
type Slot = { releaseId: string; content: any; overrides: Record<string, any>; loadedAt: number };
const slots = new Map<string, Promise<Slot>>();
/** Which scorecards run there is part of the key: another copy of the API sees by it that a scorecard was switched. */
const slotKey = (env: { id: string; overrides?: any } | null, unit: string, releaseId: string) => `${env?.id ?? ''}|${unit}|${releaseId}|${Object.entries<any>(env ? stateOf(env).units : {}).filter(([u, pin]) => u.startsWith('scorecard:') && pin?.releaseId).map(([u, pin]) => `${u}=${pin.releaseId}`).sort().join(',')}`;
async function loadSlot(projectId: string, env: { id: string; overrides?: any } | null, unit: string, releaseId: string): Promise<Slot> {
  const k = slotKey(env, unit, releaseId); const hit = slots.get(k); if (hit) return hit;
  for (const old of Array.from(slots.keys())) if (old.startsWith(`${env?.id ?? ''}|${unit}|${releaseId}|`)) slots.delete(old);
  const p = (async () => { const c = contentOf(await releaseIn(projectId, releaseId)); if (!c) throw new NotFoundError('Release');
    return { releaseId, content: c, overrides: await overridesFrom(projectId, c, await scorecardOverrides(projectId, env)), loadedAt: Date.now() }; })();
  slots.set(k, p); p.catch(() => slots.delete(k)); return p;
}
/** Also what this copy remembers of the environment: the next call sees the switch. */
function dropSlots(envId: string) { forgetEnvironments(); for (const k of Array.from(slots.keys())) if (k.startsWith(`${envId}|`)) slots.delete(k); }

/** A release that was revoked after its go-live was planned, or since it was live last, does not go live. */
async function liveable(projectId: string, id: string) { const r = await releaseIn(projectId, id); if (r.status === 'REVOKED') throw new ValidationError(`${r.name} is revoked`); return r; }
/** claim: the mark of a planned go-live; the switch is made only while that plan is still there with it. */
async function activate(envId: string, s: any, user: AuthUser, claim?: string) {
  const e = await prisma.environment.findUnique({ where: { id: envId } }); if (!e) throw new NotFoundError('Environment');
  const r = await liveable(e.projectId, s.releaseId);
  if (String(s.unit).startsWith('product:')) await loadSlot(e.projectId, e, s.unit, s.releaseId); // load before the switch
  if (s.canaryPercent) {
    const by = `${r.name} for ${s.canaryPercent}% of the calls`;
    const put = await changeState(e.id, st => { const pin = pinOf(st, s.unit); if (claim && pin.scheduled?.takenUntil !== claim) return false;
      if (!pin.releaseId) throw new ValidationError('A canary needs a release already live for the other calls');
      pin.canary = { releaseId: s.releaseId, percent: s.canaryPercent, seed: `canary-${s.releaseId}`, since: new Date().toISOString(), approvedBy: s.approvedBy, ...said({ requestedBy: s.requestedBy, note: s.note }) };
      pin.watch = watchOf(s.releaseId, user, s); delete pin.smoke; return { gone: replacePlan(pin, { releaseId: s.releaseId, what: by, own: !!claim, canary: true }) }; });
    if (!put) return null;
    await replaced(e, s.unit, put.gone, by, user);
    await audit(e.projectId, user, 'unit.canary.start', s.releaseId, { env: e.name, percent: s.canaryPercent, ...said({ approvedBy: s.approvedBy, requestedBy: s.requestedBy, note: s.note, checks: s.checks }) });
    await afterSwitch(e.id, s.unit, s.releaseId, user, s);
    return { canary: s.canaryPercent };
  }
  return switchPin(e.id, s.unit, s.releaseId, user, 'activate', s, { claim });
}

async function switchPin(envId: string, unit: string, releaseId: string, user: AuthUser, why: 'activate' | 'rollback' | 'auto-rollback' | 'canary-complete', meta: any = {}, only: { /** while this release is the live one */ instead?: string; /** while this plan is there */ claim?: string } = {}) {
  const e = await prisma.environment.findUnique({ where: { id: envId } }); if (!e) throw new NotFoundError('Environment');
  const r = await liveable(e.projectId, releaseId); const goes = why === 'activate' || why === 'canary-complete';
  if (unit.startsWith('product:')) await loadSlot(e.projectId, e, unit, releaseId);
  const by = goes ? r.name : `the roll back to ${r.name}`;
  const done = await changeState(e.id, st => { const pin = pinOf(st, unit); const from: string | null = pin.releaseId || null;
    if ((only.instead && from !== only.instead) || (only.claim && pin.scheduled?.takenUntil !== only.claim)) return false as const;
    // watched from the switch on, also where the smoke run after it does not come to an end
    pin.releaseId = releaseId; pin.since = new Date().toISOString(); pin.watch = goes ? watchOf(releaseId, user, meta) : null; delete pin.smoke; delete pin.canary; const gone = replacePlan(pin, { releaseId, what: by, own: !!only.claim });
    pin.history = [...(pin.history || []), { releaseId, name: r.name, at: pin.since, why, by: who(user), approvedBy: meta.approvedBy || null, requestedBy: meta.requestedBy || null, note: noteOf(meta.note ?? meta.why), from }].slice(-50);
    return { from, gone }; });
  if (!done) return null;
  const { from } = done;
  // scorecards are read by products: their loaded slots are rebuilt with the new scorecard
  if (unit.startsWith('scorecard:')) dropSlots(e.id);
  await audit(e.projectId, user, `unit.${why}`, releaseId, { env: e.name, unit, from, ...meta }); await replaced(e, unit, done.gone, by, user);
  if (goes) await afterSwitch(e.id, unit, releaseId, user, meta);
  return { unit, env: e.name, release: r.name, from };
}

/** A plan that something else overtook is told in the change history too. */
async function replaced(e: { name: string; projectId: string }, unit: string, plan: Waiting | null, by: string, user: AuthUser) {
  if (plan) await audit(e.projectId, user, 'unit.activate.replaced', plan.releaseId, { env: e.name, unit, at: plan.at, by });
}

/** Take back a planned go-live before its time, on a frozen day too: nothing goes live by it. */
export async function cancelPlan(data: { projectId: string; env: string; unit: string; note?: string }, user: AuthUser) {
  const u = parseUnit(data.unit); const p = await mustRelease(user, data.projectId, u); const e = await envOf(p.id, data.env);
  const was: Waiting = await changeState(e.id, st => { const pin = st.units[u.id]; const plan = pin?.scheduled; if (!plan) throw new NotFoundError('Planned go-live');
    if (new Date(plan.takenUntil || 0) > new Date()) throw new AppError('CONFLICT', 'It is going live at this moment: look again in a few minutes', 409);
    delete pin.scheduled; return plan; });
  await audit(p.id, user, 'unit.activate.cancelled', was.releaseId, { env: e.name, unit: u.id, at: was.at, ...said({ note: noteOf(data.note) }) });
  return { cancelled: was.releaseId, unit: u.id, env: e.name, at: was.at };
}

/** finish a canary: all calls go to the canary release */
export async function completeCanary(data: { projectId: string; env: string; unit: string }, user: AuthUser) {
  const u = parseUnit(data.unit); const p = await mustRelease(user, data.projectId, u);
  const e = await envOf(p.id, data.env); await assertOpenHere(p.id, e, user); const c = stateOf(e).units[u.id]?.canary; if (!c) throw new ValidationError('No canary running');
  const f = await frozenFor(p.id, user); if (f) throw new AppError('PROJECT_FROZEN', `${await frozenText(f)}. The partial rollout goes on at ${c.percent}% of the calls until then`, 409);
  return switchPin(e.id, u.id, c.releaseId, user, 'canary-complete', said({ approvedBy: c.approvedBy, requestedBy: c.requestedBy, note: c.note }));
}

// ---------------------------------------------------------------------------------------------- smoke test + watch
const DEFAULT_TH = { errorRate: 0.05, p95Ms: 3000, approvalSwing: 0.15, minCalls: 20 };
const watchOf = (releaseId: string, user: AuthUser, s: any) => ({ releaseId, since: new Date().toISOString(), until: new Date(Date.now() + 30 * 60_000).toISOString(), thresholds: { ...DEFAULT_TH, ...(s.thresholds || {}) }, autoRollback: !!s.autoRollback, by: user.userId, alerts: [] as any[], last: null });
async function afterSwitch(envId: string, unit: string, releaseId: string, user: AuthUser, s: any) {
  const e = await prisma.environment.findUnique({ where: { id: envId } }); if (!e) return;
  let smoke: any = null;
  try {
    const r = await prisma.release.findUnique({ where: { id: releaseId } }); const c = contentOf(r);
    if (unit.startsWith('product:')) { const slot = await loadSlot(e.projectId, e, unit, releaseId); const { dryRunTopic } = await import('./testing.js'); const t = await topicOf(e.projectId, c);
      const res = t ? await dryRunTopic(t.id, slot.overrides) : []; smoke = { at: new Date().toISOString(), total: res.length, passed: res.filter(x => x.pass).length, failed: res.filter(x => !x.pass).map(x => x.name).slice(0, 20) }; }
    else smoke = { at: new Date().toISOString(), total: 0, passed: 0, failed: [], note: 'No product cases for this unit' };
  } catch (err: any) { smoke = { at: new Date().toISOString(), error: String(err?.message || err) }; }
  const bad: string | null = smoke.error || (smoke.failed?.length ? `Smoke test: ${smoke.failed.length} of ${smoke.total} cases fail` : null);
  // another release may have taken its place while the cases ran: that one has a watch of its own
  const here = await changeState(e.id, st => { const pin = pinOf(st, unit); if ((pin.releaseId !== releaseId && pin.canary?.releaseId !== releaseId) || pin.watch?.releaseId !== releaseId) return false;
    pin.smoke = smoke; if (bad) pin.watch.alerts.push({ at: smoke.at, kind: 'smoke', message: bad }); return true; });
  await audit(e.projectId, user, 'unit.smoke', releaseId, { env: e.name, unit, smoke });
  if (here && bad && s.autoRollback) await autoRollback(e.id, unit, releaseId, user, bad);
}

/** Takes a release that fails its watch out again. It does not throw: nobody is at the screen, so what stopped it is told beside the unit. */
async function autoRollback(envId: string, unit: string, releaseId: string, user: AuthUser, why: string) {
  const e = await prisma.environment.findUnique({ where: { id: envId } }); if (!e) return;
  try {
    const back = await changeState(envId, st => { const pin = pinOf(st, unit);
      if (pin.canary?.releaseId !== releaseId) return false;
      delete pin.canary; pin.watch = { ...(pin.watch || {}), ended: 'auto rollback' }; return { live: pin.releaseId }; });
    if (back) { await audit(e.projectId, user, 'unit.auto-rollback', back.live, { env: e.name, unit, why, canary: true }); await tellOfUnit(e, unit, 'Rolled back by its checks', `${why}. All calls go to the release that was live`, { releaseId }); return; }
    const pin: any = stateOf(await prisma.environment.findUnique({ where: { id: envId } }) || e).units[unit]; if (pin?.releaseId !== releaseId) return;
    // the last one that ran here and was not revoked since
    const ran: string[] = (pin.history || []).map((h: any) => String(h.releaseId)).filter((x: string) => x !== releaseId).reverse();
    const good = new Set((await prisma.release.findMany({ where: { projectId: e.projectId, id: { in: ran }, status: { not: 'REVOKED' as any } }, select: { id: true } })).map(r => r.id));
    const prev = ran.find(x => good.has(x)); if (!prev) throw new ValidationError('no earlier release that is still approved ran here');
    const to = await switchPin(envId, unit, prev, user, 'auto-rollback', { why }, { instead: releaseId });
    if (to) await tellOfUnit(e, unit, 'Rolled back by its checks', `${why}. ${to.release} is live again`, { releaseId, to: prev });
  } catch (err: any) {
    const message = `It could not be rolled back: ${String(err?.message || err)}`;
    const told = await changeState(envId, st => { const w = st.units[unit]?.watch; if (w?.releaseId !== releaseId || w.alerts.some((a: any) => a.message === message)) return false; w.alerts.push({ at: new Date().toISOString(), kind: 'rollback', message }); return true; });
    if (told) { await audit(e.projectId, user, 'unit.auto-rollback.failed', releaseId, { env: e.name, unit, why, message }); await tellOfUnit(e, unit, 'Not rolled back', `${why}. ${message}`, { releaseId }); }
  }
}
/** Calls that reach a release through what is live in an environment; they keep that environment as lineage.releaseEnv, their own column names the installation. */
const CALLS = ['operation', 'topic', 'decision_flow', 'trigger', 'event'];
/** The outcome a kept answer says: of a product, or in the body an API sent. Empty when it says none: an API may answer with other fields. */
const outcomeIn = (o: any): string => { const b = o?.body ?? o; const v = b?.outcome ?? b?.decision?.outcome ?? b?.decision; return typeof v === 'string' ? v : ''; };
/** told: the answers that say an outcome; the approval rate is of those. */
async function metrics(envName: string, releaseId: string, since: Date, until?: Date) {
  const rows = (await prisma.execution.findMany({ where: { createdAt: { gte: since, ...(until ? { lte: until } : {}) }, lineage: { path: ['releaseId'], equals: releaseId },
    OR: [{ targetType: 'release', environment: envName }, { targetType: { in: CALLS }, lineage: { path: ['releaseEnv'], equals: envName } }] }, orderBy: { createdAt: 'desc' }, select: { status: true, duration: true, output: true, lineage: true }, take: 5000 }))
    .filter(r => (r.lineage as any)?.arm !== 'challenger');   // a challenger answers with its own changes, not those of the release
  const n = rows.length; if (!n) return { calls: 0, told: 0, errorRate: 0, p95Ms: 0, approvalRate: null as number | null };
  const d = rows.map(r => r.duration || 0).sort((a, b) => a - b);
  const told = rows.map(r => outcomeIn(r.output)).filter(Boolean);
  return { calls: n, told: told.length, errorRate: rows.filter(r => r.status !== 'SUCCESS').length / n, p95Ms: d[Math.min(n - 1, Math.floor(n * 0.95))], approvalRate: told.length ? told.filter(o => /approve/i.test(o)).length / told.length : null };
}
const planDue = (pin: any) => !!pin?.scheduled && new Date(pin.scheduled.at) <= new Date() && !(new Date(pin.scheduled.takenUntil || 0) > new Date());
/** Until it was closed, however late: the API may have stood still when it ended. */
const watched = (pin: any) => !!pin?.watch?.until && !pin.watch.ended;
/** How often a plan that waits says that somebody still looks at it. */
const SEEN = 15 * 60_000;
/** The project is frozen when the time of a plan comes: the plan stays, says until when, and goes live at the first look after the
 *  freeze. Whoever asked for it, or approved it, may be named in the freeze: then it goes live as planned. */
async function heldByFreeze(e: { id: string; name: string; projectId: string }, unit: string, plan: any): Promise<boolean> {
  const f = await frozenOn(e.projectId, [plan.askerId, plan.approverId]); if (!f) return false;
  const marked = await changeState(e.id, st => { const p = st.units[unit]?.scheduled; if (!p || p.releaseId !== plan.releaseId || p.at !== plan.at) return false; const was = p.held;
    if (was?.until === f.to && Date.now() - +new Date(was.seen) < SEEN) return false;
    p.held = { until: f.to, seen: new Date().toISOString() }; return { first: !was }; });
  if (!marked || !marked.first) return true;
  const text = `${await frozenText(f)}. It goes live after that`;
  await audit(e.projectId, { userId: plan.approverId, email: '' } as AuthUser, 'unit.activate.held', plan.releaseId, { env: e.name, unit, at: plan.at, until: f.to, reason: f.reason });
  await tellOfUnit(e, unit, 'Planned go-live waits', `${plan.release || plan.releaseId}: ${text}`, { releaseId: plan.releaseId, at: plan.at, until: f.to });
  return true;
}
/** A planned go-live whose time has come. The plan stays until the switch takes it away, only marked as taken: a copy of the API that
 *  stops half way, or a database that does not answer, leaves it for the next look. Two copies do not take the same one. */
async function runPlan(e: { id: string; name: string; slug: string; projectId: string }, unit: string): Promise<boolean> {
  const s: any = await changeState(e.id, st => { const pin = st.units[unit]; if (!planDue(pin)) return false; pin.scheduled.takenUntil = new Date(Date.now() + 5 * 60_000).toISOString(); pin.scheduled.tries = (pin.scheduled.tries || 0) + 1; return { ...pin.scheduled }; });
  if (!s) return false;
  const u = await prisma.user.findUnique({ where: { id: s.approverId } }).catch(() => null);
  const by = { userId: s.approverId, email: u?.email } as any;
  // a plan that was replaced, or a release that somebody put live meanwhile, is left as it is
  try {
    const r = await liveable(e.projectId, s.releaseId); await assertPlanStands(r, unit, e, s.held?.seen ?? s.at, by);   // late is counted from the end of the freeze it waited for
    // what else runs there may have changed since it was approved
    const check = await checkCompatibility(e.projectId, r, await prisma.environment.findUniqueOrThrow({ where: { id: e.id } })); if (!check.ok) throw new ValidationError(`Blocked: ${check.blockers.join('; ')}`);
    const { takenUntil, tries: _n, held: _h, ...plan } = s; await activate(e.id, { ...plan, unit, at: null }, by, takenUntil);
  } catch (err: any) {
    // nobody is at the screen when the time comes: what stopped it is kept beside the unit and in the change history
    const message = String(err?.message || err);
    // a database that does not answer may do so at the next look; what is refused is refused again
    const refused = err instanceof AppError && err.statusCode < 500 && err.code !== 'CONFLICT';
    if (!refused && s.tries < 3) { console.error('[units]', e.id, unit, message); return true; }
    const missed = await changeState(e.id, st => { const pin = pinOf(st, unit); if (pin.scheduled?.takenUntil !== s.takenUntil) return false; delete pin.scheduled; pin.missed = { releaseId: s.releaseId, at: s.at, message }; return true; });
    // without the plan it went live, and is watched: what failed came after
    if (missed) { await audit(e.projectId, by, 'unit.activate.failed', s.releaseId, { env: e.name, unit, at: s.at, message }).catch(() => {}); await tellOfUnit(e, unit, 'Did not go live as planned', `${s.release || s.releaseId}: ${message}`, { releaseId: s.releaseId, at: s.at }); }
    else console.error('[units]', e.id, unit, message);
  }
  return true;
}
/** The figures of a release that went live a short while ago. */
async function lookAt(e: { id: string; name: string; projectId: string }, unit: string, pin: any): Promise<boolean> {
  const w = pin.watch; const th = w.thresholds || DEFAULT_TH; const since = new Date(w.since);
  const now = await metrics(e.name, w.releaseId, since, new Date(w.until));
  const prevId = (pin.history || []).filter((h: any) => h.releaseId !== w.releaseId).slice(-1)[0]?.releaseId || (pin.canary ? pin.releaseId : null);
  const base = prevId ? await metrics(e.name, prevId, new Date(since.getTime() - 24 * 3600_000)) : null;
  const alerts: string[] = [];
  if (now.calls >= th.minCalls) {
    if (now.errorRate > th.errorRate) alerts.push(`Error rate ${(now.errorRate * 100).toFixed(1)}% is over ${(th.errorRate * 100).toFixed(1)}%`);
    if (now.p95Ms > th.p95Ms) alerts.push(`p95 ${now.p95Ms} ms is over ${th.p95Ms} ms`);
    if (base?.approvalRate != null && now.approvalRate != null && base.told >= th.minCalls && now.told >= th.minCalls && Math.abs(now.approvalRate - base.approvalRate) > th.approvalSwing) alerts.push(`Approval rate moved from ${(base.approvalRate * 100).toFixed(1)}% to ${(now.approvalRate * 100).toFixed(1)}%`);
  }
  // only this watch is changed, and only if it is still the one the figures are about
  const still = await changeState(e.id, st => { const at = st.units[unit]?.watch; if (!at || at.ended || at.releaseId !== w.releaseId || at.since !== w.since) return false;
    at.last = { at: new Date().toISOString(), ...now, baseline: base }; at.alerts ||= [];
    for (const a of alerts) if (!at.alerts.some((x: any) => x.message === a)) at.alerts.push({ at: new Date().toISOString(), kind: 'threshold', message: a });
    if (new Date(at.until) < new Date()) at.ended = 'watch over'; return true; });
  // seen long after the watch was over, the figures say nothing about today: they stay as an alert
  if (!still || !alerts.length || !w.autoRollback || tooLate(w.until)) return false;
  await autoRollback(e.id, unit, w.releaseId, { userId: w.by } as any, alerts[0]); return true;
}
let looking: Promise<number> | null = null, stopped = false;
/** Planned go-lives and watches of every environment. One look at a time in this copy of the API; one unit that fails does not stop the others. */
export function checkWatches(): Promise<number> { return looking ||= look().finally(() => { looking = null; }); }
async function look() {
  let n = 0;
  for (const seen of (await prisma.environment.findMany()).filter(x => x.overrides)) for (const unit of Object.keys(stateOf(seen).units)) {
    if (stopped) return n; const was = stateOf(seen).units[unit]; if (!planDue(was) && !watched(was)) continue;
    try {
      // what happened since the list was read counts: an environment before this one can take a while
      const e = await prisma.environment.findUnique({ where: { id: seen.id } }); const pin = e && stateOf(e).units[unit]; if (!e || !pin) continue;
      // a plan that waits for the end of a freeze does not keep a watch from being looked at
      const goes = planDue(pin) && !(await heldByFreeze(e, unit, pin.scheduled));
      if (goes ? await runPlan(e, unit) : watched(pin) && await lookAt(e, unit, pin)) n++;
    } catch (err: any) { console.error('[units]', seen.id, unit, err?.message || err); }
  }
  return n;
}
let timer: NodeJS.Timeout | null = null;
export function startWatcher() { if (timer) return; timer = setInterval(() => { checkWatches().catch(() => {}); }, 60_000); timer.unref?.(); }
/** A copy that is being taken down starts no go-live any more. */
export function stopWatcher() { stopped = true; if (timer) clearInterval(timer); timer = null; }

// ---------------------------------------------------------------------------------------------- deciding in an environment
/** Run a product as an environment runs it: its live release (or the canary share), environment values by name, recorded with the release id. */
export async function decide(data: { projectId: string; env: string; product: string; input: any; key?: string }, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user); const e = await envOf(p.id, data.env);
  const unit = `product:${data.product}`; const st = stateOf(e); const pin = st.units[unit];
  if (!pin?.releaseId) throw new ValidationError(`${data.product} has no release live in ${e.name}`);
  let releaseId = pin.releaseId; let arm = 'live';
  if (pin.canary) { const key = String(data.key ?? JSON.stringify(data.input ?? {})); arm = pickArm([{ name: 'canary', percent: pin.canary.percent }, { name: 'live', percent: 100 - pin.canary.percent }], key, pin.canary.seed); if (arm === 'canary') releaseId = pin.canary.releaseId; }
  const slot = await loadSlot(p.id, e, unit, releaseId); // this call keeps this slot to the end even if a switch happens meanwhile
  const values: Record<string, any> = {}; const used: string[] = [];
  for (const [k, v] of Object.entries<any>(st.values)) { if (v.secretRef) continue; values[`env.${k}`] = v.value; used.push(k); }
  const input = { ...(data.input || {}), ...values };
  const t = await topicOf(p.id, slot.content); if (!t) throw new ValidationError('The release has no product to run');
  // it is a real run: where the product, or the release, sends something or writes to another system it needs the editor role
  const { mayRunTests, sendsWhat } = await import('./reach-out.js'); await mayRunTests('topic', t.id, p.id, user, true);
  if ((slot.content.flows || []).some((f: any) => (f.graph?.nodes || []).some(sendsWhat))) await assertProjectAccess(p.id, user, 'write');
  const { runTopic } = await import('./topic-run.js');
  const releaseName = (await prisma.release.findUnique({ where: { id: releaseId }, select: { name: true } }))?.name || releaseId;
  const { keepDecision } = await import('./decision-record.js');
  // this environment's release, served as the API would: a failed step is an error, never a decision
  const { answer, executionId, ms } = await keepDecision({ topicId: t.id, projectId: p.id, input, environment: e.name, targetType: 'release', lineage: { releaseId, release: releaseName, unit, arm } },
    () => servingPin.run({ environment: e.name, releaseId }, () => runTopic(t.id, input, { serve: true, scorecards: false, run: { projectId: p.id, userId: user.userId } }) as Promise<any>))
    .catch((err: any) => { throw REFUSALS.has(err?.code) ? err : new ValidationError(String(err?.message || err)); });
  return { environment: e.name, releaseId, arm, output: answer.output, environmentValues: used, ms, executionId };
}

// ---------------------------------------------------------------------------------------------- overview
export async function overview(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  const { units: all, P } = await discover(p.id); const units = await unitsSeen(p.id, all, user);
  const envs = await prisma.environment.findMany({ where: { projectId: p.id }, orderBy: { createdAt: 'asc' } });
  const rels = await unitReleases(p.id);
  const byId = new Map(rels.map(r => [r.id, r]));
  const name = (id?: string | null) => (id ? byId.get(id)?.name || id : null);
  const edges = between(edgesOf(all, P), units);
  const latestShared = new Map<string, any>();
  for (const r of rels) { const m: any = r.manifest; if (m.kind === 'shared_rule' && r.status === 'PUBLISHED' && !latestShared.has(m.unit)) latestShared.set(m.unit, m); }
  const pending = await prisma.reviewRequest.findMany({ where: { projectId: p.id, status: 'PENDING', targetType: { in: ['unit_release', 'unit_activate', 'unit_rollback'] } }, orderBy: { createdAt: 'desc' } });
  return {
    environments: envs.map(e => ({ id: e.id, name: e.name })),
    units: units.map(u => {
      const mine = rels.filter(r => (r.manifest as any).unit === u.id);
      const live = Object.fromEntries(envs.map(e => { const pin = stateOf(e).units[u.id] || {}; return [e.name, { releaseId: pin.releaseId || null, release: name(pin.releaseId), canary: pin.canary ? { release: name(pin.canary.releaseId), percent: pin.canary.percent } : null, scheduled: pin.scheduled ? { release: name(pin.scheduled.releaseId), at: pin.scheduled.at, waitsUntil: pin.scheduled.held?.until ?? null } : null, missed: pin.missed ? { release: name(pin.missed.releaseId), at: pin.missed.at, message: pin.missed.message } : null, smoke: pin.smoke || null, watch: pin.watch || null, history: (pin.history || []).slice(-10) }]; }));
      // a shared rule with a newer approved release than the version this product runs: adopt when ready
      const updates = u.kind === 'product' ? edges.filter(e => e.from === u.id && e.to.startsWith('shared_rule:')).map(e => {
        const latest = latestShared.get(e.to); const pinned = (mine.find(r => r.status === 'PUBLISHED')?.manifest as any)?.pins?.find((x: any) => x.unit === e.to)?.version ?? null;
        return latest && (pinned == null || latest.unitVersion > pinned) ? { unit: e.to, releaseId: rels.find(r => (r.manifest as any).unit === e.to && r.status === 'PUBLISHED')!.id, version: latest.unitVersion, current: pinned } : null; }).filter(Boolean) : [];
      return { id: u.id, kind: u.kind, label: KIND_LABEL[u.kind], name: u.name, releases: mine.length, latest: mine[0] ? rel(mine[0]) : null, live, uses: edges.filter(e => e.from === u.id), usedBy: edges.filter(e => e.to === u.id), updates };
    }),
    pending: pending.map(r => ({ id: r.id, type: r.targetType, title: r.title, by: r.submittedBy, at: r.createdAt })),
  };
}

// ---------------------------------------------------------------------------------------------- shared rule: adopt / send to all
export async function adopt(data: { projectId: string; product: string; sharedReleaseId: string; note?: string }, user: AuthUser) {
  return createRelease({ projectId: data.projectId, unit: `product:${data.product}`, sharedFrom: data.sharedReleaseId, note: data.note || 'Adopt shared rule' }, user);
}
/** one release per product that uses the shared rule, each with its own impact and its own approval */
export async function sendToAll(releaseId: string, user: AuthUser) {
  const s = await prisma.release.findUnique({ where: { id: releaseId } }); const m: any = s?.manifest;
  if (!s || m?.kind !== 'shared_rule') throw new NotFoundError('Shared rule release');
  await assertProjectAccess(s.projectId, user, 'write');
  if (s.status !== 'PUBLISHED') throw new ValidationError(`${s.name} is not approved yet`);
  await assertReleaser(s.projectId, user);                                  // each product is asked again when its release is made
  const { units, P } = await discover(s.projectId);
  const users = edgesOf(units, P).filter(e => e.to === m.unit).map(e => units.find(x => x.id === e.from)!).filter(x => x?.kind === 'product');
  const out = [];
  for (const u of users) { try { const r = await createRelease({ projectId: s.projectId, unit: u.id, sharedFrom: s.id, note: `${s.name} sent to all products using it` }, user); out.push({ product: u.name, release: r.name, releaseId: r.id, review: r.review, diff: r.diff, cases: r.cases }); } catch (e: any) { out.push({ product: u.name, error: String(e?.message || e) }); } }
  await audit(s.projectId, user, 'unit.shared.send-to-all', s.id, { products: out.map(o => o.product) });
  return { shared: s.name, products: out };
}

// ---------------------------------------------------------------------------------------------- export / import (.xrb)
export async function exportRelease(id: string, user: AuthUser) {
  const r = await prisma.release.findUnique({ where: { id } }); const m: any = r?.manifest; if (!r || m?.format !== 'xrules-unit-release') throw new NotFoundError('Release');
  await assertProjectAccess(r.projectId, user);
  const u = parseUnit(m.unit);
  await (await import('../services/access.service.js')).assertCapable(user, 'export_data', { area: AREA[u.kind] as any, projectId: r.projectId, product: productOfUnit(u) });
  if (!(await unitsSeen(r.projectId, [u], user)).length) throw new ForbiddenError('Your team cannot view the releases of this product');
  // environment values never travel: only the names of the keys the release needs
  const file = { format: 'xrules-release-bundle', formatVersion: 1, release: { name: r.name, unit: m.unit, kind: m.kind, key: m.key, unitVersion: m.unitVersion, approved: r.status === 'PUBLISHED', createdAt: r.createdAt, createdBy: m.createdBy },
    body: { format: m.format, unit: m.unit, kind: m.kind, key: m.key, unitVersion: m.unitVersion, content: m.content, pins: m.pins, requiredEnv: m.requiredEnv, overridable: m.overridable },
    checksum: m.checksum, signature: m.signature, keyId: m.keyId, diff: m.diff, cases: m.cases,
    // that it was approved is signed too: the word "approved" alone could be written into the file by anyone
    approval: r.status === 'PUBLISHED' ? sign(`${m.checksum}|approved`) : null };
  await audit(r.projectId, user, 'unit.export', r.id, { checksum: m.checksum });
  return file;
}

export async function importRelease(data: { projectId: string; env: string; file: any; fileName?: string; apply?: boolean; at?: string; canaryPercent?: number; autoRollback?: boolean; note?: string }, user: AuthUser) {
  plannedAt(data.at);                                                            // before anything is kept
  let f = data.file; if (typeof f === 'string') { try { f = JSON.parse(f); } catch { f = null; } }
  if (!f || f.format !== 'xrules-release-bundle' || !f.body?.content) throw new ValidationError('Not an xRules release file (.xrb)');
  const u = parseUnit(f.body.unit); const p = await mustRelease(user, data.projectId, u);
  if (data.apply) await assertNotFrozen(p.id, user, { on: goesAt(plannedAt(data.at)) });   // before a release is kept that could not go live
  const steps: { step: string; ok: boolean; detail?: any }[] = [];
  // 1 signature and checksum
  const sum = checksumOf(f.body); const sumOk = sum === f.checksum;
  const signed = (text: string, by: any) => { try { return !!by && crypto.timingSafeEqual(Buffer.from(sign(text), 'hex'), Buffer.from(String(by), 'hex')); } catch { return false; } };
  const sigOk = signed(sum, f.signature); const approvedAtSource = signed(`${sum}|approved`, f.approval);
  steps.push({ step: 'Checksum', ok: sumOk, detail: sumOk ? sum : `File says ${f.checksum}, content is ${sum}` });
  steps.push({ step: 'Signature', ok: sigOk, detail: sigOk ? `key ${f.keyId}` : `Not signed by this installation's key (file key ${f.keyId || 'none'}, here ${keyId()})` });
  const e = await envOf(p.id, data.env); const st = stateOf(e);
  // 2 what is there now
  const cur = st.units[u.id]?.releaseId ? await prisma.release.findUnique({ where: { id: st.units[u.id].releaseId } }) : null;
  const diff = diffContent(contentOf(cur), f.body.content);
  steps.push({ step: `Difference with ${cur ? cur.name : 'nothing'} live in ${e.name}`, ok: true, detail: diff });
  // 3 dependencies and compatibility, 4 environment keys (as an unsaved release)
  const fake: any = { name: f.release?.name, status: 'PUBLISHED', manifest: { ...f.body, checksum: sum } };
  const check = await checkCompatibility(p.id, fake, e);
  const missingKeys = check.blockers.filter(b => b.startsWith('Missing environment value'));
  steps.push({ step: 'Dependencies', ok: !check.blockers.some(b => !b.startsWith('Missing environment value')), detail: { blockers: check.blockers.filter(b => !b.startsWith('Missing environment value')), warnings: check.warnings } });
  steps.push({ step: 'Environment values', ok: !missingKeys.length, detail: { required: f.body.requiredEnv, missing: missingKeys } });
  // 5 dry run on the target: the release's logic with this environment's scorecards, not exposed to callers
  let dry: any = null;
  try { if (u.kind === 'product') { const o = await overridesFrom(p.id, f.body.content, await scorecardOverrides(p.id, e)); const t = await topicOf(p.id, f.body.content); const { dryRunTopic } = await import('./testing.js'); const res = t ? await dryRunTopic(t.id, o) : []; dry = { total: res.length, passed: res.filter(x => x.pass).length, failed: res.filter(x => !x.pass).map(x => x.name) }; }
    else dry = { total: 0, passed: 0, failed: [], note: 'Dry run covers products; this unit is checked through the products that use it after approval' };
    steps.push({ step: 'Dry run on target', ok: !dry.failed?.length, detail: dry });
  } catch (err: any) { steps.push({ step: 'Dry run on target', ok: false, detail: String(err?.message || err) }); }
  const ok = steps.every(s => s.ok);
  const result: any = { file: data.fileName || null, release: f.release?.name, unit: u.id, environment: e.name, checksum: sum, ok, steps, applied: false };
  await audit(p.id, user, data.apply ? 'unit.import.apply' : 'unit.import.dry-run', p.id, { file: data.fileName || null, checksum: sum, unit: u.id, env: e.name, ok });
  if (!data.apply) return result;
  if (!ok) throw new ValidationError(`Import blocked: ${steps.filter(s => !s.ok).map(s => s.step).join(', ')}`);
  // 6 keep the release (same checksum = same release), then 7 approval to activate (scheduled / canary)
  let r = (await unitReleases(p.id, u.id)).find(x => (x.manifest as any).checksum === sum);
  // one that nobody approved where it was made is approved here first, like a release made here
  if (!r) {
    const waits = !approvedAtSource && await reviewRequired(p.id);
    const name = await (async () => { let n = `${f.release?.name || u.key} (imported)`; for (let i = 2; await prisma.release.findFirst({ where: { projectId: p.id, name: n } }); i++) n = `${f.release?.name || u.key} (imported ${i})`; return n; })();
    r = await prisma.release.create({ data: { projectId: p.id, name, description: data.note || null, status: waits ? 'DRAFT' : 'PUBLISHED', createdById: user.userId,
      manifest: { ...f.body, checksum: sum, keyId: f.keyId, signature: f.signature, diff, cases: f.cases || null, createdBy: f.release?.createdBy, imported: { file: data.fileName || null, by: who(user), at: new Date().toISOString(), from: f.release?.name, approvedAtSource }, rules: [], flows: [], models: [] } as any } });
    if (waits) {
      const review = await prisma.reviewRequest.create({ data: { projectId: p.id, targetType: 'unit_release', targetId: r.id, title: `Release ${r.name}`, submittedBy: who(user), submittedById: user.userId, note: data.note || `Import of ${data.fileName || f.release?.name}`, evidence: { diff, cases: f.cases || null, dryRun: dry } as any, snapshot: { unit: u.id, area: AREA[u.kind], checksum: sum } as any } });
      await audit(p.id, user, 'unit.release.create', r.id, { unit: u.id, version: f.body.unitVersion, checksum: sum, review: review.id, imported: true });
      return { ...result, applied: true, releaseId: r.id, releaseName: r.name, review: review.id, waiting: `${r.name} was not approved where it was made: it waits for approval here, then ask to put it live in ${e.name}` };
    }
  }
  const act = await requestActivate({ releaseId: r.id, env: e.name, at: data.at, canaryPercent: data.canaryPercent, autoRollback: data.autoRollback, note: data.note || `Import of ${data.fileName || f.release?.name}` }, user);
  return { ...result, applied: true, releaseId: r.id, releaseName: r.name, review: act.review };
}

// ---------------------------------------------------------------------------------------------- report (audit)
export async function report(id: string, user: AuthUser) {
  const r = await prisma.release.findUnique({ where: { id } }); const m: any = r?.manifest; if (!r || m?.format !== 'xrules-unit-release') throw new NotFoundError('Release');
  const p = await assertProjectAccess(r.projectId, user); const u = parseUnit(m.unit);
  if (!(await unitsSeen(p.id, [u], user)).length) throw new ForbiddenError('Your team cannot view the releases of this product');
  const reviews = await prisma.reviewRequest.findMany({ where: { projectId: r.projectId, targetId: r.id, targetType: { in: ['unit_release', 'unit_activate', 'unit_rollback'] } }, orderBy: { createdAt: 'asc' } });
  const logs = await prisma.auditLog.findMany({ where: { workspaceId: p.workspaceId, resourceId: r.id, action: { startsWith: 'unit.' } }, orderBy: { createdAt: 'asc' }, include: { user: { select: { email: true } } } });
  const envs = await prisma.environment.findMany({ where: { projectId: r.projectId } });
  const where = envs.map(e => { const pin = stateOf(e).units[m.unit] || {}; return { environment: e.name, live: pin.releaseId === r.id, canary: pin.canary?.releaseId === r.id ? pin.canary.percent : null, history: (pin.history || []).filter((h: any) => h.releaseId === r.id || h.from === r.id), smoke: pin.releaseId === r.id ? pin.smoke : null, watch: pin.watch?.releaseId === r.id ? pin.watch : null }; });
  return { release: rel(r), approvals: reviews.map(x => ({ type: x.targetType, title: x.title, status: x.status, requestedBy: x.submittedBy, decidedBy: x.reviewedBy, requestedAt: x.createdAt, decidedAt: x.decidedAt, why: x.note, note: x.decisionNote })),
    timeline: logs.map(l => ({ at: l.createdAt, by: l.user?.email || null, action: l.action, details: l.details })), environments: where,
    tests: m.cases, rollbacks: where.flatMap(w => w.history.filter((h: any) => /rollback/.test(h.why)).map((h: any) => ({ environment: w.environment, ...h }))) };
}
export function reportMarkdown(x: any) {
  const L: string[] = []; const r = x.release;
  L.push(`# Release report: ${r.name}`, '', `Unit: ${r.unit} · version ${r.version} · status ${r.status}`, `Checksum: ${r.checksum}`, `Made by ${r.createdBy} at ${new Date(r.createdAt).toISOString()}`, '');
  L.push('## What changed', ''); if (!r.diff.length) L.push('Nothing changed against the previous release.'); for (const d of r.diff) L.push(`- ${d.object} ${d.name}${d.line ? `, line ${d.line}${d.label ? ` (${d.label})` : ''}` : d.label ? ` (${d.label})` : ''}: ${d.change}${d.from !== undefined ? ` ${JSON.stringify(d.from)} → ${JSON.stringify(d.to)}` : ''}`);
  L.push('', '## Test results', ''); const cs = Array.isArray(r.cases) ? r.cases : []; if (!cs.length) L.push('No product cases.'); for (const c of cs) L.push(`- ${c.topic || c.product}: ${c.passed ?? '-'} of ${c.total ?? '-'} pass (before ${c.passedBefore ?? '-'}), ${c.changed?.length ?? 0} cases changed result${c.changed?.length ? ': ' + c.changed.map((z: any) => z.name).join(', ') : ''}`);
  L.push('', '## Approvals', ''); for (const a of x.approvals) L.push(`- ${a.title}: ${a.status} · asked by ${a.requestedBy} ${new Date(a.requestedAt).toISOString()} · decided by ${a.decidedBy || '-'} ${a.decidedAt ? new Date(a.decidedAt).toISOString() : ''}`);
  L.push('', '## Environments', ''); for (const w of x.environments) L.push(`- ${w.environment}: ${w.live ? 'live' : w.canary ? `canary ${w.canary}%` : 'not live'}${w.smoke ? ` · smoke ${w.smoke.passed}/${w.smoke.total}` : ''}${w.watch?.alerts?.length ? ` · alerts: ${w.watch.alerts.map((a: any) => a.message).join('; ')}` : ''}`);
  L.push('', '## Rollbacks', ''); if (!x.rollbacks.length) L.push('None.'); for (const b of x.rollbacks) L.push(`- ${b.environment} ${b.at}: ${b.why} by ${b.by}`);
  L.push('', '## Timeline', ''); for (const t of x.timeline) L.push(`- ${new Date(t.at).toISOString()} ${t.by || ''} ${t.action}`);
  return L.join('\n');
}

export async function classify(data: { ruleId: string; unit: 'scorecard' | 'api' | null }, user: AuthUser) {
  const r = await prisma.rule.findUnique({ where: { id: data.ruleId } }); if (!r) throw new NotFoundError('Rule');
  await assertEditItem('rule', r.id, user);
  const tags = (r.tags || []).filter(t => !t.startsWith('unit:')); if (data.unit) tags.push(`unit:${data.unit}`);
  await prisma.rule.update({ where: { id: r.id }, data: { tags } });
  await audit(r.projectId, user, 'unit.classify', r.id, { rule: r.name, unit: data.unit });
  return { id: r.id, name: r.name, tags };
}

async function audit(projectId: string, user: AuthUser, action: string, id: string, meta?: any) {
  const { audit: a } = await import('../services/governance.service.js');
  await a(projectId, user, action, 'release', id, meta);
}

// ---------------------------------------------------------------------------------------------- serving
/**
 * What serving (topic API calls, bulk runs, decide-from-database, the champion side of champion / challenger) runs:
 * the release live for this installation's environment (XRULES_ENV, matched to the in-app environment of that name).
 * A product release wins; else the whole-project release pinned to the environment; else null: no release is live, and
 * platform/served.ts runs the latest published version of each rule. Studio test runs never come here.
 */
/** An API operation's pinning for the call being served: an environment (promotion-path stage) and/or a release. */
export const servingPin = new AsyncLocalStorage<{ environment?: string | null; releaseId?: string | null }>();

type Released = { overrides: Record<string, any>; releaseId: string; release: string; scope?: 'product' | 'environment'; /** the environment it is live in; none when the API names the release itself */ environment?: string; scorecards?: string[];
  /** the rules and flows the release holds, as it holds them (flows: undefined in a release from before it held them) */
  items?: any[]; flows?: any[];
  /** keys of rules and flows nobody had approved when a project release was made: it does not hold them */
  notApproved?: Set<string> };
export async function servingOverrides(t: { id: string; projectId: string; product: string | null; name: string }): Promise<Released | null> {
  const { currentEnvironment } = await import('../modules/index.js');
  const op = servingPin.getStore();
  const envName = op?.environment || currentEnvironment();
  const e = await cachedEnv(t.projectId, envName); if (!e && !op?.releaseId) return null;   // a pinned release answers also where no environment was made
  const unit = `product:${productOf(t)}`; const pin = op?.releaseId ? { releaseId: op.releaseId } : stateOf(e).units[unit];
  let project = (e?.releaseId ?? null) as string | null; const envId = e?.id ?? '';
  if (pin?.releaseId) {
    const r = await prisma.release.findFirst({ where: { id: pin.releaseId, projectId: t.projectId }, select: { name: true, status: true } });
    // an operation names its release itself: one that waits for approval, or was revoked, answers nobody
    if (op?.releaseId && r?.status !== 'PUBLISHED') throw new NotPublishedError(`The release this API is pinned to${r ? ` (${r.name})` : ''} is not approved`);
    if (op?.releaseId && !(await hasUnitContent(op.releaseId))) project = op.releaseId;                   // a whole-project release
    else {
      const slot = await loadSlot(t.projectId, e, unit, pin.releaseId);
      if ((slot.content.topics || []).some((x: any) => x.id === t.id)) return { overrides: slot.overrides, releaseId: pin.releaseId, release: r?.name || pin.releaseId, scope: 'product', environment: op?.releaseId ? undefined : e.name, items: slot.content.rules || [], flows: slot.content.flows,
        scorecards: (slot.content.pins || []).map((x: any) => String(x.unit)).filter((x: string) => x.startsWith('scorecard:')).map((x: string) => x.slice(10)) };
    }
  }
  if (project) {
    const k = `legacy|${envId}|${project}|${t.id}`; let hit = legacy.get(k);
    if (!hit) { hit = (async () => { const r = await prisma.release.findFirst({ where: { id: project!, projectId: t.projectId } }); const bundle = (r?.manifest as any)?.bundle; const parts = bundle?.parts || {}; const rules = (parts.rules || []) as any[]; if (!rules.length) return null;
      const live = await prisma.rule.findMany({ where: { projectId: t.projectId, topicId: t.id }, select: { id: true, slug: true, type: true } });
      const bySlug = new Map(rules.map(x => [x.key, x])); const o: Record<string, any> = {};
      for (const lr of live) { const x = bySlug.get(lr.slug); o[lr.id] = x ? x.definition : emptyDef(lr.type); }
      return { overrides: o, releaseId: r!.id, release: r!.name, scope: 'environment' as const, items: rules, flows: parts.flows as any[] | undefined, notApproved: new Set<string>((bundle.notApproved || []).map((x: any) => String(x.key))) }; })(); legacy.set(k, hit); hit.catch(() => legacy.delete(k)); }
    const held = await hit;
    if (!held && op?.releaseId) throw new NotPublishedError('The release this API is pinned to lists versions only, without their content: make a new release and pin that');
    return held;
  }
  return null;
}
const unitContent = new Map<string, boolean>();   // a release never changes what it holds
async function hasUnitContent(id: string) {
  let v = unitContent.get(id);
  if (v === undefined) { v = !!contentOf(await prisma.release.findUnique({ where: { id }, select: { manifest: true } })); unitContent.set(id, v); }
  return v;
}
const legacy = new Map<string, Promise<any>>();
const envCache = new Map<string, { at: number; v: Promise<any> }>();
/** Tests start from nothing: what an environment holds is remembered for three seconds. */
export const forgetEnvironments = () => envCache.clear();
function cachedEnv(projectId: string, name: string) {
  const k = `${projectId}|${name}`; const c = envCache.get(k);
  if (c && Date.now() - c.at < 3000) return c.v;
  const v = servingEnvironment(projectId, name);
  envCache.set(k, { at: Date.now(), v }); return v;
}
