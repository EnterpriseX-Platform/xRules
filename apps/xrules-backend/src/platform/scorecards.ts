// Scorecards: a library item with a contract. Risk Modeling owns the inside (points, bins, segments);
// products see the contract only — inputs (words), outputs (score, band, reason codes, scorecard id), version,
// owner team and the Model Validation approval — and pin the version they run.
// The contract lives on the library item: inputSchema = the input words, outputSchema = outputs + "x-contract".
// Versions are the item's rule versions; an approved version is PUBLISHED (approved by Model Validation).
// At run time a product runs the scorecard in its own release, in-process (the step is a library reference);
// Risk can also call it on its own: POST /{tenant}/v1/scores/<scorecard>?v=<version> (see scorecardApi below).
import { keepRef, stable } from '../services/live-version.js';
import { asRowError, StepFailedError } from './served.js';
import { scoreUrl } from '../utils/public-url.js';
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError, ForbiddenError } from '../utils/errors.js';
import { assertEdit, assertProjectAccess, assertView } from '../services/_access.js';
import { assertRuleChange } from '../services/edit-any.js';
import { assertNotFrozen } from '../services/freeze.js';
import { assertInForce, NotInForceError } from '../services/effective.js';
import type { AuthUser } from '../middleware/auth.js';
import { hasTeam, TEAMS } from './teams.js';
import { askFor, decideVersion, endRequest, usesRequests } from './version-requests.js';
import { tableWords } from '../services/rule-tables.js';

export type Contract = {
  code: string; ownerTeam: string; approverTeam: string;
  outputs: { score: string; band?: string; reasons?: string[]; id?: string };
  segments?: { when: string; label: string; version?: number }[];
  description?: string;
};
const C = (r: any): Contract | null => (r?.outputSchema && typeof r.outputSchema === 'object' && (r.outputSchema as any)['x-contract']) || null;
const sameJson = (a: any, b: any) => JSON.stringify(stable(a ?? null)) === JSON.stringify(stable(b ?? null));
/** The part of the contract that decides an answer: which words are given back, and which version a segment runs. */
const decides = (c: Contract) => [c.outputs, c.segments || []];
/** A version from before the contract was kept with it takes the one that is in force, before that one is edited. */
async function keepContract(item: any) {
  const c = C(item); if (!c) return;
  for (const v of await prisma.ruleVersion.findMany({ where: { ruleId: item.id }, select: { id: true, outputSchema: true } })) if (!C(v)) await prisma.ruleVersion.update({ where: { id: v.id }, data: { outputSchema: { ...((v.outputSchema as any) || {}), 'x-contract': c } as any } });
}
const FUNCS = new Set(['IF', 'SUM', 'AVG', 'MIN', 'MAX', 'COUNT', 'ROUND', 'ROUNDDOWN', 'ROUNDUP', 'LN', 'EXP', 'ITEM', 'ABS', 'AND', 'OR', 'NOT', 'ASSIGN', 'TODAY', 'DAYS', 'MONTHS', 'YEARS', 'LEN', 'UPPER', 'LOWER', 'TRUE', 'FALSE']);

/** The words a calculation reads that none of its lines works out: the scorecard's inputs. */
export function inputWords(def: any): string[] {
  const lines: any[] = Array.isArray(def?.lines) ? def.lines : [];
  const made = new Set(lines.map(l => String(l?.name || '')));
  const used = new Set<string>();
  const scan = (e: string) => String(e || '').replace(/"[^"]*"/g, ' ').replace(/'[^']*'/g, ' ').match(/[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/g)?.forEach(w => { if (!FUNCS.has(w.toUpperCase()) && !made.has(w)) used.add(w); });
  for (const l of lines) {
    scan(l?.expr);
    // a points / lookup / grid table line reads the words named in its columns
    if (l?.table && typeof l.table === 'object') for (const w of tableWords(l.table)) if (!made.has(String(w))) used.add(String(w));
  }
  return Array.from(used).sort();
}

const pad = (n: number) => { const s = String(Math.floor(Math.abs(n))); return (n < 0 ? '-' : '') + (s.length < 4 ? '0'.repeat(4 - s.length) + s : s); };

/** Run one version of a scorecard on an input, in-process. alone: called by itself, so outside its days there is no answer; the checks also run one that starts later. */
export async function evaluate(item: any, version: number | 'latest' | 'draft', input: any, approvedOnly = false, alone = false) {
  const c = C(item); if (!c) throw new ValidationError(`${item?.name || 'This'} is not a scorecard`);
  const { runCalc, wordPaths, assertWorkedOut } = await import('../services/execute.service.js');
  const words = await wordPaths(item.projectId).catch(() => [] as string[]);
  const find = (v: number | 'latest') => (v === 'latest'
    ? prisma.ruleVersion.findFirst({ where: { ruleId: item.id, status: 'PUBLISHED' as any }, orderBy: { version: 'desc' } })
    : prisma.ruleVersion.findFirst({ where: { ruleId: item.id, version: Number(v), ...(approvedOnly && { status: 'PUBLISHED' as any }) } }));
  // the segment picks the version (a segment without one runs the version asked for). Which segments there are was approved with that version
  let segment: string | null = null; let v = version; const asked = version === 'draft' ? null : await find(version);
  for (const s of (C(asked) || c).segments || []) {
    const r = runCalc({ lines: [{ name: '__segment', expr: s.when }] }, input, words);
    // for a caller: a condition that cannot be worked out would quietly score with the version of another segment
    if (approvedOnly && r._errors?.__segment) throw new StepFailedError([{ step: `${item.name}, segment ${s.label}`, message: String(r._errors.__segment.error) }], [], '');
    if (r.__segment === true || r.__segment === 1) { segment = s.label; if (s.version && version !== 'draft') v = s.version; break; }
  }
  let def: any; let ver: number; let outputs = c.outputs;
  if (v === 'draft') { def = item.definition; ver = item.version; }
  else {
    const rv = v === version ? asked : await find(v);
    if (!rv) throw new NotFoundError(`Scorecard version ${v}`);
    def = rv.definition; ver = rv.version; outputs = (C(rv) || c).outputs;                     // as they were approved with the version that answers
  }
  if (alone) assertInForce({ name: item.name, definition: def });
  const out = runCalc(def, input, words);
  if (approvedOnly) assertWorkedOut(item, out);
  const score = out[outputs.score]; const band = outputs.band ? out[outputs.band] : null;
  const reasons = (outputs.reasons || []).filter(w => out[w] === 1 || out[w] === true || (Array.isArray(out[w]) && out[w].length)).flatMap(w => (Array.isArray(out[w]) ? out[w] : [w]));
  const id = band != null && typeof score === 'number' ? `${band}:${pad(score)}` : null;
  return { scorecard: c.code, version: ver, segment, score, band, reasons, scorecardId: id, errors: (out as any)._errors, words: out };
}

async function itemOf(idOrCode: string, projectId?: string) {
  const rows = await prisma.rule.findMany({ where: { library: true, ...(projectId ? { projectId } : {}), OR: [{ id: idOrCode }, { slug: idOrCode }, { alias: idOrCode }, { outputSchema: { path: ['x-contract', 'code'], equals: idOrCode } }] } as any });
  const r = rows.find(x => C(x)); if (!r) throw new NotFoundError('Scorecard');
  return r;
}

async function consumers(item: any) {
  const refs = await prisma.rule.findMany({ where: { libraryRef: { path: ['itemId'], equals: item.id } } as any });
  const topics = await prisma.topic.findMany({ where: { id: { in: refs.map(r => r.topicId).filter(Boolean) as string[] }, deletedAt: null } });
  return refs.map(r => { const ref: any = r.libraryRef; const t = topics.find(x => x.id === r.topicId);
    return { ruleId: r.id, topicId: r.topicId, topic: t?.name || '', product: t?.product || t?.name || '', pin: ref.pin, version: ref.version ?? null, mode: ref.mode }; });
}

/** The requests of versions, by version. Validation has to sign off only where a team does that. */
async function asked(item: any, versions: any[]) {
  const waits = new Set(versions.filter(v => v.status === 'DRAFT').map(v => v.id));                                          // a decided version keeps who signed it off
  const all = await prisma.reviewRequest.findMany({ where: { targetType: 'scorecard_version', targetId: { in: versions.map(v => v.id) } }, select: { id: true, targetId: true, status: true, signedOffBy: true, signedOffAt: true }, orderBy: { createdAt: 'asc' } });
  // the last request says how a version ended: its maker took it back, or it was refused
  const last = new Map(all.map(r => [r.targetId, r.status])); for (const v of versions) if (v.status === 'ARCHIVED') v.takenBack = String(last.get(v.id)) === 'WITHDRAWN';
  const rows = all.filter(r => (waits.has(r.targetId) ? r.status === 'PENDING' : r.signedOffAt)); if (!rows.length) return new Map<string, any>();
  const ws = (await prisma.project.findUnique({ where: { id: item.projectId }, select: { workspaceId: true } }))!.workspaceId; const signs = await (await import('../services/access.service.js')).needsSignOff(ws, 'models');
  return new Map(rows.map(r => [r.targetId, { id: r.id, signedOffBy: r.signedOffBy, signedOffAt: r.signedOffAt, waitsFor: signs && !r.signedOffAt ? 'Waiting for Model Validation' : 'Waiting for approval' }]));
}
function view(item: any, versions: any[], users: any[], canEdit: boolean, tenant = '', open = new Map<string, any>()) {
  const c = C(item)!;
  const approved = versions.filter(v => v.status === 'PUBLISHED');
  const latest = approved[0]?.version ?? null;
  return {
    id: item.id, name: item.name, code: c.code, description: c.description || item.description || '', ownerTeam: c.ownerTeam, approverTeam: c.approverTeam,
    inputs: ((item.inputSchema as any)?.words as string[]) || inputWords(item.definition), outputs: c.outputs, segments: c.segments || [],
    latestApproved: latest, draftVersion: item.version, draftChanged: !approved[0] || !sameJson(approved[0].definition, item.definition) || !sameJson(decides(C(approved[0]) || c), decides(c)),
    versions: versions.map(v => ({ version: v.version, status: v.status === 'PUBLISHED' ? 'Approved' : v.status === 'ARCHIVED' ? v.takenBack ? 'Withdrawn' : 'Sent back' : open.get(v.id)?.waitsFor ?? 'Waiting for Model Validation', review: open.has(v.id) ? { id: open.get(v.id).id, signedOffBy: open.get(v.id).signedOffBy, signedOffAt: open.get(v.id).signedOffAt } : null, note: v.message, at: v.createdAt, by: v.createdById, approvedBy: (v.changeStats as any)?.approvedBy || null, approvedAt: (v.changeStats as any)?.approvedAt || null })),
    products: users.map(u => ({ ...u, behind: latest != null && u.pin !== 'latest' && Number(u.pin) < latest })),
    // the inside is shown only to the owning team
    internals: canEdit ? { type: item.type, lines: (item.definition as any)?.lines?.length ?? 0, definition: item.definition } : null,
    canEdit,
    api: `${scoreUrl(tenant, encodeURIComponent(c.code))}?v=${latest ?? ''}`,
  };
}

export async function list(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertView(projectIdOrSlug, user, 'models');
  const items = (await prisma.rule.findMany({ where: { projectId: p.id, library: true } as any, orderBy: { name: 'asc' } })).filter(C);
  const out = [];
  for (const it of items) { const vs = await prisma.ruleVersion.findMany({ where: { ruleId: it.id }, orderBy: { version: 'desc' } }); out.push(view(it, vs, await consumers(it), false, (user as any).tenant?.slug, await asked(it, vs))); }
  return out;
}

export async function get(id: string, user: AuthUser) {
  const it = await itemOf(id); await assertView(it.projectId, user, 'models');
  const canEdit = await hasTeam(user, it.projectId, C(it)!.ownerTeam);
  const vs = await prisma.ruleVersion.findMany({ where: { ruleId: it.id }, orderBy: { version: 'desc' } });
  return view(it, vs, await consumers(it), canEdit, (user as any).tenant?.slug, await asked(it, vs));
}

/** Make a scorecard from a product's calculation: it goes to the library (approved v1) and the product pins v1. */
export async function create(data: { ruleId: string; code: string; name?: string; outputs: Contract['outputs']; segments?: Contract['segments']; description?: string; ownerTeam?: string }, user: AuthUser) {
  const r = await prisma.rule.findUnique({ where: { id: data.ruleId } }); if (!r) throw new NotFoundError('Calculation');
  await assertEdit(r.projectId, user, 'models');
  if (!(await hasTeam(user, r.projectId, TEAMS.RISK))) throw new ForbiddenError('Only Risk Modeling makes scorecards');
  await assertNotFrozen(r.projectId, user);
  if (String(r.type).toUpperCase() !== 'FORMULA') throw new ValidationError('A scorecard is a calculation (points table lines and formulas)');
  if (!data.code || !data.outputs?.score) throw new ValidationError('A scorecard needs a code and the data field that holds the score');
  let itemId: string;
  const ref: any = r.libraryRef;
  if ((r as any).library) itemId = r.id;
  else if (ref?.itemId && ref.mode !== 'own') itemId = ref.itemId;
  else itemId = (await (await import('./library.js')).shareRules([r], user)).itemId;   // the product keeps running the same lines, so its team is not asked
  const item = await prisma.rule.findUniqueOrThrow({ where: { id: itemId } });
  const contract: Contract = { code: String(data.code), ownerTeam: data.ownerTeam || TEAMS.RISK, approverTeam: TEAMS.MV, outputs: data.outputs, segments: data.segments || [], description: data.description };
  await prisma.rule.update({ where: { id: itemId }, data: { name: data.name || item.name, inputSchema: { words: inputWords(item.definition) } as any, outputSchema: { ...((item.outputSchema as any) || {}), 'x-contract': contract } as any } });
  await keepContract(await prisma.rule.findUniqueOrThrow({ where: { id: itemId } }));
  // the product stays on the version it runs today
  const v = (await prisma.ruleVersion.findFirst({ where: { ruleId: itemId, status: 'PUBLISHED' as any }, orderBy: { version: 'desc' } }))?.version ?? 1;
  for (const u of await prisma.rule.findMany({ where: { libraryRef: { path: ['itemId'], equals: itemId } } as any })) {
    const x: any = u.libraryRef; if (x.pin === 'latest') await prisma.rule.update({ where: { id: u.id }, data: { libraryRef: { ...x, pin: v } as any } });
    await keepRef(u.id, user.userId);
  }
  await log({ ...item, name: data.name || item.name, outputSchema: { 'x-contract': contract } }, user, 'scorecard.create', { ownerTeam: contract.ownerTeam });
  return get(itemId, user);
}

/** Risk changes the contract (outputs, segments) or the inside: only the owning team. */
export async function update(id: string, data: { outputs?: Contract['outputs']; segments?: Contract['segments']; description?: string; definition?: any }, user: AuthUser) {
  const it = await itemOf(id); await assertProjectAccess(it.projectId, user, 'write');
  const c = C(it)!;
  if (!(await hasTeam(user, it.projectId, c.ownerTeam))) throw new ForbiddenError(`Only ${c.ownerTeam} changes this scorecard; products see its contract`);
  await assertNotFrozen(it.projectId, user);
  const next: Contract = { ...c, ...(data.outputs ? { outputs: data.outputs } : {}), ...(data.segments ? { segments: data.segments } : {}), ...(data.description !== undefined ? { description: data.description } : {}) };
  const def = data.definition ?? it.definition;
  await keepContract(it);                                                     // callers keep the outputs and segments of the version they get
  await prisma.rule.update({ where: { id: it.id }, data: { definition: def, inputSchema: { words: inputWords(def) } as any, outputSchema: { ...((it.outputSchema as any) || {}), 'x-contract': next } as any } });
  const differs = (a: any, b: any) => JSON.stringify(stable(a ?? null)) !== JSON.stringify(stable(b ?? null)); const fields = [...(differs(def, it.definition) ? ['definition'] : []), ...(differs([next.outputs, next.segments], [c.outputs, c.segments]) ? ['outputSchema'] : []), ...(next.description !== c.description ? ['description'] : [])];
  if (fields.length) await (await import('../services/governance.service.js')).audit(it.projectId, user, 'rule.update', 'rule', it.id, { name: it.name, scorecard: c.code, fields });
  return get(it.id, user);
}

const log = async (it: any, user: AuthUser, action: string, meta: any = {}) => (await import('../services/governance.service.js')).audit(it.projectId, user, action, 'rule', it.id, { name: it.name, scorecard: C(it)?.code, ...meta });

/** A new version from the draft, sent to Model Validation. */
export async function newVersion(id: string, data: { note?: string }, user: AuthUser) {
  const it = await itemOf(id); await assertProjectAccess(it.projectId, user, 'write');
  if (!(await hasTeam(user, it.projectId, C(it)!.ownerTeam))) throw new ForbiddenError(`Only ${C(it)!.ownerTeam} makes a new version`);
  const last = await prisma.ruleVersion.findFirst({ where: { ruleId: it.id }, orderBy: { version: 'desc' } });
  const version = (last?.version || 0) + 1; await keepContract(it);
  const v = await prisma.ruleVersion.create({ data: { ruleId: it.id, version, definition: it.definition as any, outputSchema: it.outputSchema as any, status: 'DRAFT' as any, message: data.note || `Version ${version}`, createdById: user.userId } });
  await prisma.rule.update({ where: { id: it.id }, data: { version } });
  await log(it, user, 'scorecard.version', { version, note: data.note || null });
  if (await usesRequests(it.projectId)) await askFor('scorecard_version', v.id, user, data.note);
  return get(it.id, user);
}

/** With teams: Validation signs off, then an approver decides (version-requests.ts). Without: Model Validation approves, never the person who made the version. */
export async function decide(id: string, version: number, data: { decision: 'approve' | 'reject'; note?: string }, user: AuthUser) {
  const it = await itemOf(id); await assertProjectAccess(it.projectId, user);
  const c = C(it)!; const v = await prisma.ruleVersion.findFirst({ where: { ruleId: it.id, version: Number(version) } }); if (!v) throw new NotFoundError('Version');
  if (await usesRequests(it.projectId)) { await decideVersion('scorecard_version', v.id, data, user); return get(it.id, user); }
  if (!(await hasTeam(user, it.projectId, c.approverTeam))) throw new ForbiddenError(`Only ${c.approverTeam} approves scorecard versions`);
  { const tm = await import('../services/testmode.service.js'); const ws = (await prisma.project.findUnique({ where: { id: it.projectId }, select: { workspaceId: true } }))?.workspaceId;
    await tm.assertActAsApprovalAllowed(user, ws);
    if (v.createdById === user.userId && !(await tm.sodBypass(user, ws, 'own scorecard version'))) throw new ForbiddenError('You made this version; someone else approves it');
    // a colleague may have made the version out of this person's edits
    if (data.decision === 'approve' && v.createdById !== user.userId && ws && await (await import('../services/governance.service.js')).wroteRule(it.id, it.projectId, user, ws, v.createdAt) && !(await tm.sodBypass(user, ws, 'own change'))) throw new ForbiddenError('You changed this scorecard since it was last approved; someone else approves it'); }
  if (data.decision === 'approve') await assertNotFrozen(it.projectId, user, { also: [v.createdById] });
  await settle(v.id, data.decision === 'approve', data.note, user); await endRequest('scorecard_version', v.id, it.projectId, data.decision === 'approve', data.note, user);
  return get(it.id, user);
}

/** The version is approved, or sent back. Products pinned to older versions are told of an approved one. Sending back changes a version only
 *  while it waits: what callers get by now, or what is gone, is not touched by the end of an old request. */
export async function settle(versionId: string, approve: boolean, note: string | null | undefined, user: AuthUser) {
  const v = await prisma.ruleVersion.findUnique({ where: { id: versionId } }); if (!approve && v?.status !== 'DRAFT') return; if (!v) throw new NotFoundError('Scorecard version'); const it = await prisma.rule.findUniqueOrThrow({ where: { id: v.ruleId } }); const c = C(it)!;
  await prisma.ruleVersion.update({ where: { id: v.id }, data: { status: (approve ? 'PUBLISHED' : 'ARCHIVED') as any, changeStats: { ...((v as any).changeStats || {}), approvedBy: user.email, approvedAt: new Date().toISOString(), note } as any } as any });
  if (approve) {
    const proj = await prisma.project.findUnique({ where: { id: it.projectId }, select: { workspaceId: true } });
    for (const u of await consumers(it)) if (u.pin !== 'latest' && Number(u.pin) < v.version)
      await prisma.auditLog.create({ data: { workspaceId: proj!.workspaceId, userId: user.userId, action: 'scorecard.new_version', resource: 'topic', resourceId: u.topicId || '', details: { projectId: it.projectId, scorecard: c.code, scorecardId: it.id, version: v.version, pinned: u.pin, product: u.product } as any } }).catch(() => {});
  }
  await log(it, user, approve ? 'scorecard.approve' : 'scorecard.reject', { version: v.version, note: note || null });
}

/** What a product would see on another version: its cases on the pinned version and on the new one, side by side. */
export async function impact(id: string, data: { topicId: string; version?: number }, user: AuthUser) {
  const it = await itemOf(id); await assertProjectAccess(it.projectId, user);
  const ref = (await prisma.rule.findMany({ where: { topicId: data.topicId, libraryRef: { path: ['itemId'], equals: it.id } } as any }))[0];
  if (!ref) throw new NotFoundError('This product does not use the scorecard');
  const run = { projectId: ref.projectId as string, userId: user.userId };
  if (!(await (await import('./scope.js')).canOpen(ref.projectId, user.userId))) throw new NotFoundError('Product');
  await (await import('../services/view.js')).assertViewItem('topic', data.topicId, user);
  const { rehearse } = await import('./reach-out.js'); const left = new Set<string>();
  const lib = await import('./library.js');
  const r: any = ref.libraryRef; const product = (await prisma.topic.findUnique({ where: { id: data.topicId } }))?.product || '';
  const target = data.version ?? (await prisma.ruleVersion.findFirst({ where: { ruleId: it.id }, orderBy: { version: 'desc' } }))?.version ?? it.version;
  const from = await lib.baseOf(it, r.pin === 'latest' ? (r.version ?? 'latest') : r.pin);
  const to = await lib.baseOf(it, target);
  const defOf = (b: any) => lib.materialize(ref.type, b, r.mode === 'extend' ? r.diff : undefined, product).definition;
  const { runTopic } = await import('./topic-run.js');
  const cases = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: data.topicId }, orderBy: { createdAt: 'asc' } });
  const c = C(it)!; const rows: any[] = []; const { openTo } = await import('./decision-cases.js'); const open = await openTo(cases, user); let seen = 0;
  let approvedOld = 0, approvedNew = 0;
  const approved = (o: any) => /^approve/i.test(String(o?.outcome ?? o?.FinalDecision ?? ''));
  for (const k of cases) {
    const a = await rehearse(left, () => runTopic(data.topicId, k.input, { overrides: { [ref.id]: defOf(from) }, run })).catch((e: any) => ({ output: { error: e.message } } as any));
    const b = await rehearse(left, () => runTopic(data.topicId, k.input, { overrides: { [ref.id]: defOf(to) }, run })).catch((e: any) => ({ output: { error: e.message } } as any));
    const sa = a.output?.[c.outputs.score], sb = b.output?.[c.outputs.score];
    const changed = JSON.stringify([a.output?.outcome, a.output?.[c.outputs.band || '']]) !== JSON.stringify([b.output?.outcome, b.output?.[c.outputs.band || '']]);
    // a recorded decision this person may not read: that it changes, not what it got; the figures are of the others
    if (!open(k)) { rows.push({ id: k.id, name: k.name, inputHidden: true, changed }); continue; }
    seen++; if (approved(a.output)) approvedOld++; if (approved(b.output)) approvedNew++;
    rows.push({ id: k.id, name: k.name, scoreBefore: sa, scoreAfter: sb, bandBefore: a.output?.[c.outputs.band || ''], bandAfter: b.output?.[c.outputs.band || ''], outcomeBefore: a.output?.outcome, outcomeAfter: b.output?.outcome, changed });
  }
  return { scorecard: c.code, from: from.version, to: to.version, total: rows.length, hidden: rows.length - seen, approvalBefore: seen ? approvedOld / seen : null, approvalAfter: seen ? approvedNew / seen : null,
    changed: rows.filter(x => x.changed).length, rows, notPerformed: [...left] };
}

/** Adopt: the product takes the version (its cases must pass, see library.takeNew). */
export async function adopt(id: string, data: { topicId: string; version: number; force?: boolean }, user: AuthUser) {
  const it = await itemOf(id); await assertProjectAccess(it.projectId, user);
  const ref = (await prisma.rule.findMany({ where: { topicId: data.topicId, libraryRef: { path: ['itemId'], equals: it.id } } as any }))[0];
  if (!ref) throw new NotFoundError('This product does not use the scorecard');
  await assertRuleChange(ref, user);   // which version a product runs is the product's own choice
  const v = await prisma.ruleVersion.findFirst({ where: { ruleId: it.id, version: Number(data.version) } });
  if (!v || String(v.status) !== 'PUBLISHED') throw new ValidationError('Only a version approved by Model Validation can be adopted');
  const lib = await import('./library.js'); const r: any = ref.libraryRef;
  const t = await prisma.topic.findUnique({ where: { id: data.topicId } });
  const next = lib.materialize(ref.type, { definition: v.definition, version: v.version }, r.mode === 'extend' ? r.diff : undefined, t?.product || '').definition;
  const { dryRunTopic } = await import('./testing.js');
  const cases = await dryRunTopic(data.topicId, { [ref.id]: next }, user);
  const failed = cases.filter(c => !c.pass);
  if (failed.length && !data.force) return { adopted: false, version: v.version, total: cases.length, failed: failed.map(c => ({ name: c.name, checks: c.checks.filter(x => !x.ok).map(x => x.message) })) };
  const waits = await lib.takeVersion(ref, { ...r, pin: v.version }, next);
  await (await import('../services/governance.service.js')).audit(ref.projectId, user, 'library.take', 'rule', ref.id, { name: ref.name, from: r.pin, to: v.version, failedCases: failed.length, ...(waits && { waits }) });
  return { adopted: true, waits, version: v.version, total: cases.length, failed: failed.length };
}

/** Score one input (studio "Try", and the standalone API for Risk backtesting / validation). */
export async function score(idOrCode: string, version: string | undefined, input: any, scope: { projectId?: string; workspaceId?: string; projectIds?: string[]; user?: AuthUser }) {
  let it: any;
  if (scope.user) { it = await itemOf(idOrCode, scope.projectId); await assertProjectAccess(it.projectId, scope.user); }
  else {
    const rows = await prisma.rule.findMany({ where: { library: true, project: { workspaceId: scope.workspaceId }, ...(scope.projectIds?.length && { projectId: { in: scope.projectIds } }), OR: [{ id: idOrCode }, { slug: idOrCode }, { outputSchema: { path: ['x-contract', 'code'], equals: idOrCode } }] } as any });
    it = rows.find(x => C(x)); if (!it) throw new NotFoundError('Scorecard');
  }
  // a caller with an API key gets approved versions only; the draft is for the Studio
  if (!scope.user && version === 'draft') throw new ValidationError('v must be a version number');
  const v = version === undefined || version === '' || version === 'latest' ? 'latest' : version === 'draft' ? 'draft' : Number(version);
  if (v !== 'latest' && v !== 'draft' && isNaN(v as number)) throw new ValidationError('v must be a version number');
  const rows = Array.isArray(input) ? input : [input];
  const { onRuleDay } = await import('./decision-day.js');   // the day of the request, else today in the organization, as for any other rule
  const out = []; for (const x of rows) {
    try { const { words, ...rest } = await onRuleDay({ projectId: it.projectId }, x || {}, () => evaluate(it, v as any, x || {}, !scope.user, true)); out.push(rest); }
    catch (e: any) { if (!Array.isArray(input) || !(e instanceof StepFailedError || e instanceof NotInForceError)) throw e; out.push(asRowError(e)); }   // one row of many: its own error
  }
  return Array.isArray(input) ? out : out[0];
}

export { C as contractOf };
