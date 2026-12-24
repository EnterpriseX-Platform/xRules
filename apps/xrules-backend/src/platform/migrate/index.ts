// Migration from other decision engines: pick an importer for a file, read it into a plan with a mapping report,
// create a project from the plan, rerun the legacy test cases against it and compare, and export a topic as DMN.
// Importers are plug-ins (types.ts); adding one means adding it to IMPORTERS.
import { prisma } from '../../config/database.js';
import { AppError, ForbiddenError, NotFoundError, ValidationError } from '../../utils/errors.js';
import { assertEdit, assertEditItem, assertProjectAccess } from '../../services/_access.js';
import { assertNotFrozen } from '../../services/freeze.js';
import { assertViewItem, onlySeen } from '../../services/view.js';
import type { AuthUser } from '../../middleware/auth.js';
import type { Importer, ImportPlan } from './types.js';
import { dmn, exportDmn } from './dmn.js';
import { strategyXml } from './strategy-xml.js';
import { blaze, pega } from './planned.js';
import { casesFrom, excel, isWorkbook, workbookText } from './excel.js';
import { getPath, sameValue, tally, type Checked } from './reconcile.js';
import { FIELDS_MAX } from './pairing.js';
import { decisionDateIn } from '../../services/table-eval.js';
import { dayOf, timeOf } from '../shadow.js';
import { zoneOf, type Zone } from '../decision-day.js';

export { getPath, sameValue };
export const IMPORTERS: Importer[] = [excel, strategyXml, dmn, blaze, pega];

export function importers() {
  return IMPORTERS.map(i => ({ key: i.key, name: i.name, formats: i.formats, ready: i.ready !== false, assumptions: i.assumptions }));
}

const textOf = async (body: any): Promise<string> => {
  if (typeof body?.text === 'string') return body.text;
  if (typeof body?.base64 === 'string') { const buf = Buffer.from(body.base64, 'base64'); return isWorkbook(buf, body.fileName) ? workbookText(buf, body.fileName) : buf.toString('utf8'); }
  throw new ValidationError('Send the file as text or base64');
};
function pick(text: string, fileName?: string, key?: string) {
  const i = key ? IMPORTERS.find(x => x.key === key) : IMPORTERS.find(x => x.detect(text, fileName));
  if (!i) throw new ValidationError('No importer recognises this file');
  if (i.ready === false) throw new ValidationError(`${i.name}: this importer is planned but not built yet`);
  return i;
}
const summary = (plan: ImportPlan) => {
  const by: Record<string, { mapped: number; partial: number; unmapped: number }> = {};
  for (const r of plan.report) { const k = (by[r.kind] ||= { mapped: 0, partial: 0, unmapped: 0 }); k[r.status]++; }
  return { kinds: by, mapped: plan.report.filter(r => r.status === 'mapped').length, partial: plan.report.filter(r => r.status === 'partial').length, unmapped: plan.report.filter(r => r.status === 'unmapped').length,
    steps: plan.topics.reduce((a, t) => a + t.steps.length, 0), tables: (plan.reference || []).length };
};

/** A workbook has no name of its own: the name of the file is the name of the project. */
const nameIn = (key: string, file?: string) => (key === 'excel' && file ? file.replace(/\.(xlsx|xlsm|csv)$/i, '').replace(/[_]+/g, ' ').trim().slice(0, 100) || undefined : undefined);
/** Reading a file is work for the server: a person may have one read and three waiting, so the right file can follow some that were dropped by mistake. */
const reading = new Map<string, number>();
async function inLine<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const n = reading.get(userId) || 0; if (n >= 4) throw new AppError('BUSY', 'Your last files are still being read. Try again in a moment', 429); reading.set(userId, n + 1);
  try { return await fn(); } finally { const left = reading.get(userId)! - 1; if (left) reading.set(userId, left); else reading.delete(userId); }
}
type FileBody = { text?: string; base64?: string; fileName?: string; importer?: string; name?: string; fieldMap?: any };
/** Read a file without creating anything: which importer, the mapping report and what would be made. For those who may make a project. */
export async function preview(body: FileBody & { projectId?: string }, user: AuthUser, tenant: any) {
  if (body.projectId) await assertEdit(body.projectId, user, 'products'); else if (tenant?.role === 'VIEWER') throw new ForbiddenError('Viewers cannot import rules'); return inLine(user.userId, () => previewOf(body));
}
async function previewOf(body: FileBody) {
  const text = await textOf(body); const imp = pick(text, body.fileName, body.importer);
  const plan = imp.parse(text, { name: body.name || nameIn(imp.key, body.fileName), fieldMap: body.fieldMap });
  return { importer: { key: imp.key, name: imp.name }, name: plan.name, summary: summary(plan), report: plan.report,
    topics: plan.topics.map(t => ({ name: t.name, steps: t.steps.map(s => ({ name: s.name, rules: s.rules.map(r => ({ name: r.name, type: r.type })) })) })),
    reference: (plan.reference || []).map(r => ({ name: r.name, type: r.type, rows: r.definition?.rules?.length || 0 })),
    ...(plan.tables && { tables: plan.tables }), ...(plan.fields?.length && { fields: plan.fields.slice(0, FIELDS_MAX), fieldsLeft: Math.max(0, plan.fields.length - FIELDS_MAX) }), cases: plan.cases?.length || 0 };
}

/** Create a new project from a file: words, reasons, a steps topic per plan topic, reference tables, and the report. */
export async function importFile(body: FileBody & { projectId?: string }, user: AuthUser, tenant: any) {
  // who may not make anything of the file has it not read either
  if (body.projectId) { const p = await assertEdit(body.projectId, user, 'products'); await assertNotFrozen(p.id, user); } else if (tenant?.role === 'VIEWER') throw new ForbiddenError('Viewers cannot import rules');
  return inLine(user.userId, () => importOf(body, user, tenant));
}
async function importOf(body: FileBody & { projectId?: string }, user: AuthUser, tenant: any) {
  const text = await textOf(body); const imp = pick(text, body.fileName, body.importer);
  const plan = imp.parse(text, { name: body.name || nameIn(imp.key, body.fileName), fieldMap: body.fieldMap });
  let projectId = body.projectId;
  // asked before a project is made, so nobody is left with an empty one: a file makes products, and words and reasons with them
  const areas = ['products', ...((plan.reasons || []).length || (plan.words || []).length ? ['data'] : [])] as ('products' | 'data')[];
  if (projectId) for (const a of areas) await assertEdit(projectId, user, a);
  else if (tenant?.id) { const { assertTeam } = await import('../../services/access.service.js'); for (const a of areas) await assertTeam(user, a, 'edit', { workspaceId: tenant.id, projectId: 'new' }); }
  if (!plan.topics.length) throw new ValidationError('No decision table could be read from this file, so nothing was made');
  if (!projectId) {
    const { createProject } = await import('../../services/projects.service.js');
    const p: any = await createProject({ name: body.name || plan.name, description: `Imported from ${body.fileName || imp.name}` }, user, tenant);
    projectId = p.id;
  }
  const p = await assertProjectAccess(String(projectId), user, 'write');
  // the file adds reasons beside those live products use: what callers get now is kept first
  if (body.projectId) await (await import('../product-live.js')).keepLive(p.id);
  const res = await applyPlan(p.id, plan, user);
  // the mapping report travels with the topic it made (projects have no settings of their own)
  const migration = { importer: imp.key, importerName: imp.name, file: body.fileName || null, at: new Date().toISOString(), by: user.email || user.userId, byId: user.userId, summary: summary(plan), report: plan.report.slice(0, 20000), fieldMap: body.fieldMap || null };
  for (const m of res.topics) await prisma.topic.update({ where: { id: m.topicId }, data: { settings: { migration } as any } }).catch(() => {});
  await (await import('../../services/governance.service.js')).audit(p.id, user, 'project.import', 'project', p.id, { file: body.fileName || null, importer: imp.key, products: res.topics.map(t => t.name) });
  // the cases in the file are run at once, so the first thing seen is how far the import answers as the file says
  if (plan.cases?.length && res.topics[0]) { const id = res.topics[0].topicId; await compare(id, { cases: plan.cases }, user).then(async () => (await import('../testing.js')).runForTarget('topic', id, user.userId)).catch(() => {}); }
  return { projectId: p.id, ...res, summary: summary(plan) };
}

export async function applyPlan(projectId: string, plan: ImportPlan, user: AuthUser) {
  const { upsertTerm } = await import('../vocabulary.js');
  const { createRule } = await import('../../services/rules.service.js');
  const topics = await import('../topics.js');
  const have = new Set((await prisma.vocabularyTerm.findMany({ where: { projectId }, select: { path: true } })).map((x: any) => x.path));
  for (const w of plan.words || []) if (!have.has(pathSafe(w.path))) { await upsertTerm({ projectId, term: w.term, path: pathSafe(w.path), type: w.type }, user).catch(() => {}); have.add(pathSafe(w.path)); }
  const codes = new Set((await prisma.reasonCode.findMany({ where: { projectId, deletedAt: null }, select: { code: true } })).map((x: any) => x.code));
  const newReasons = (plan.reasons || []).filter(r => !codes.has(r.code)).map((r, i) => ({ projectId, code: r.code, text: r.text, outcome: r.outcome || 'Decline', priority: 100 + i }));
  if (newReasons.length) await prisma.reasonCode.createMany({ data: newReasons });
  const made: { topicId: string; name: string; rules: number }[] = [];
  for (const tp of plan.topics) {
    const t = await topics.create({ projectId, name: tp.name, goal: tp.goal, shape: 'steps', stages: tp.steps.map(s => s.name) }, user);
    const stages: { name: string; items: string[] }[] = [];
    for (const s of tp.steps) {
      const ids: string[] = [];
      for (const r of s.rules) { const rule: any = await createRule({ project_id: projectId, name: r.name, type: r.type, definition: r.definition, topic_id: t.id } as any, user); ids.push(rule.id); }
      stages.push({ name: s.name, items: ids });
    }
    // reference tables sit in the topic, outside every step, so they are there to read and never run
    for (const r of plan.reference || []) await createRule({ project_id: projectId, name: r.name, type: r.type, definition: r.definition, topic_id: t.id } as any, user).catch(() => {});
    await topics.setStages(t.id, { stages }, user);
    made.push({ topicId: t.id, name: t.name, rules: stages.reduce((a, s) => a + s.items.length, 0) });
  }
  return { topics: made };
}
const pathSafe = (p: string) => String(p).replace(/\s+/g, '_');

// ---------- rerun legacy cases and compare
/** The cases of a workbook, or the decisions of another system, by the names the project has for its data. */
export const casesIn = async (text: string, projectId: string) => casesFrom(text, await prisma.vocabularyTerm.findMany({ where: { projectId, deletedAt: null }, select: { term: true, path: true } }));
type OldCase = { name?: string; scenario?: string; input: any; expected: Record<string, any>; at?: string };
/** A case that says when it was decided is decided on that day again, the day it was here, unless its data names a day or the time cannot be read. */
export function onItsDay<C extends OldCase>(c: C, zone?: Zone): C { const day = c.at && !decisionDateIn(c.input) ? dayOf(timeOf(c.at, zone), zone) : null; return day && !isNaN(+day) ? { ...c, input: { ...(c.input || {}), _decisionDate: day.toISOString().slice(0, 10) } } : c; }
// "New12", "PortfolioMgmt 3: CLOP 80%" → "New", "PortfolioMgmt": the words before the first number
const groupOf = (name: string) => (String(name).match(/^\D*?(?=\s*\d|$)/)?.[0] || '').replace(/[\s:_-]+$/, '').replace(/\s+/g, ' ').trim() || 'Cases';

/** The most cases one comparison runs. */
export const CASE_LIMIT = 2000;
/** Run each case through a topic and compare with its expected values, by field, by rule and by reason; unless keep is false, also saves the cases as the topic's test cases. */
export async function compare(topicId: string, body: { base64?: string; fileName?: string; cases?: OldCase[]; fields?: string[]; keep?: boolean }, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  await assertEditItem('topic', t.id, user);
  // a product that reads its day from a field of the case is given the case as it is
  const zone = await zoneOf(t.projectId), dated = (c: OldCase) => ((t.settings as any)?.decisionDateField ? c : onItsDay(c, zone));
  const sent = (typeof body.base64 === 'string' ? await casesIn(await textOf(body), t.projectId) : Array.isArray(body.cases) ? body.cases : []) as OldCase[]; const cases = sent.slice(0, CASE_LIMIT).map(dated); if (!cases.length) throw new ValidationError('No cases');
  const { runTopic, importCases, makes, topicSettings } = await import('../topic-run.js');
  const set = topicSettings(t), count = tally(set.outputs, set.noReason.outcome);
  const rows: any[] = []; const byField = new Map<string, { pass: number; total: number }>(), groups = new Map<string, { cases: number; allPass: number; checks: number; pass: number }>();
  const started = Date.now();
  for (const c of cases) {
    const name = String(c.name || c.scenario || `Case ${rows.length + 1}`).trim();
    let out: any = {}, trace: any[] = []; let error: string | null = null;
    try { const res = await runTopic(t.id, c.input || {}); out = res.output || {}; trace = res.trace || []; } catch (e: any) { error = String(e?.message || e); }
    const diffs: { field: string; got: any; want: any }[] = [], results: Checked[] = []; let checks = 0, pass = 0;
    for (const [k, want] of Object.entries(c.expected || {})) {
      if (body.fields && !body.fields.includes(k)) continue;
      if (want === null || want === undefined || want === '') continue;
      checks++; const got = getPath(out, k); const ok = sameValue(k, got, want); results.push({ field: k, ok, got, want });
      const f = byField.get(k) || { pass: 0, total: 0 }; byField.set(k, f); f.total++; if (ok) { f.pass++; pass++; } else diffs.push({ field: k, got: got === undefined ? null : got, want });
    }
    if (!error) count.add(trace, out, c.expected || {}, results);
    const g = groups.get(groupOf(name)) || { cases: 0, allPass: 0, checks: 0, pass: 0 }; groups.set(groupOf(name), g); g.cases++; g.checks += checks; g.pass += pass; if (checks && pass === checks && !error) g.allPass++;
    rows.push({ name, checks, pass, error, diffs: diffs.slice(0, 60) });
  }
  const kept = body.keep === false ? null : await importCases({ topicId: t.id, rows: cases.map(c => ({ name: String(c.name || c.scenario || ''), input: c.input || {}, expected: c.expected || {} })) }, user).catch(() => null);
  const rules = await prisma.rule.findMany({ where: { topicId: t.id, status: { not: 'ARCHIVED' as any } }, select: { id: true, name: true, type: true, definition: true } });
  const { byRule, byReason, skipped } = count.done(rules.map((r: any) => ({ id: r.id, name: r.name, type: String(r.type), definition: r.definition, makes: makes(r) })));
  const checks = rows.reduce((a, r) => a + r.checks, 0), pass = rows.reduce((a, r) => a + r.pass, 0);
  const result = { topicId, at: new Date().toISOString(), ms: Date.now() - started, cases: rows.length, left: sent.length - cases.length, kept: !!kept, casesAllPass: rows.filter(r => r.checks && r.pass === r.checks && !r.error).length, checks, pass, byField: Object.fromEntries(byField), byRule, byReason, skipped, groups: Object.fromEntries(groups), rows };
  // the cases that differ are kept first; the settings are read again, since they may have changed while the cases ran
  const differs = (r: any) => r.error || r.diffs.length; const first = rows.length > 500 ? [...rows.filter(differs), ...rows.filter(r => !differs(r))].slice(0, 500) : rows;
  const now = await prisma.topic.findUnique({ where: { id: t.id }, select: { settings: true } });
  await prisma.topic.update({ where: { id: t.id }, data: { settings: { ...(((now || t).settings as any) || {}), migrationCompare: { ...result, rows: first } } as any } }).catch(() => {});
  return result;
}

export async function lastCompare(topicId: string, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user);
  return (t.settings as any)?.migrationCompare || null;
}

export async function projectMigration(projectId: string, user: AuthUser) {
  const p: any = await assertProjectAccess(projectId, user);
  const topics = await onlySeen('topic', await prisma.topic.findMany({ where: { projectId: p.id, deletedAt: null }, select: { id: true, projectId: true, name: true, product: true, settings: true }, orderBy: { createdAt: 'asc' } }), user);
  const { canSign, signOffs } = await import('./report.js'); const imported = topics.filter((t: any) => t.settings?.migration), signed = await signOffs(imported, p.workspaceId);
  const mine = new Set((await Promise.all(imported.map(async (t: any) => ((await canSign(t, user, p.workspaceId)) ? t.id : null)))).filter(Boolean));
  return { projectId: p.id, topics: topics.map((t: any) => ({ id: t.id, name: t.name, migration: (t.settings as any)?.migration || null, compare: (t.settings as any)?.migrationCompare || null, signoff: signed.get(t.id)?.[0] ?? null, canSign: mine.has(t.id) })) };
}

// ---------- AI-assisted field mapping: only the model configured for this workspace, never a hosted cloud model
export async function aiStatus(workspaceId: string | null) {
  const cfg = await inHouseModel(workspaceId);
  return cfg ? { connected: true, name: cfg.name, model: cfg.model } : { connected: false, message: 'No AI model connected' };
}
async function inHouseModel(workspaceId: string | null) {
  const ai = await import('../../services/ai-models.service.js');
  const cfg = await ai.resolve(workspaceId, 'draft_rule');
  if (!cfg) return null;
  const cloud = cfg.provider === 'anthropic' || cfg.provider === 'azure_openai' || /api\.openai\.com|anthropic\.com|openai\.azure\.com|googleapis\.com/i.test(cfg.baseUrl);
  return cloud ? null : cfg;
}
/** Suggest a field map (this project's words ↔ legacy data paths) with the configured model. */
export async function aiSuggest(body: { words: string[]; legacy: string[]; workspaceId?: string | null }) {
  const cfg = await inHouseModel(body.workspaceId || null);
  if (!cfg) return { connected: false, message: 'No AI model connected', suggestions: [] };
  const ai = await import('../../services/ai-models.service.js');
  const words = (body.words || []).slice(0, 300), legacy = (body.legacy || []).slice(0, 2000);
  const text = await ai.chat(cfg, 'You map business data names between two systems. Answer JSON only: {"pairs":[{"word":"…","legacy":"…","confidence":0-1}]}. Use only names from the lists; leave out words with no good match.',
    [{ role: 'user', content: `Words:\n${words.join('\n')}\n\nLegacy paths:\n${legacy.join('\n')}` }], { json: true });
  let pairs: any[] = []; try { pairs = JSON.parse(text.replace(/^```(json)?|```$/g, '')).pairs || []; } catch { pairs = []; }
  return { connected: true, model: cfg.model, suggestions: pairs.filter(p => words.includes(p.word) && legacy.includes(p.legacy)) };
}

// ---------- export
export async function exportTopicDmn(topicId: string, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user);
  const stages: any[] = Array.isArray(t.stages) ? (t.stages as any[]) : [];
  const order = stages.flatMap((s: any) => (s?.items || []).map(String));
  const rules = await prisma.rule.findMany({ where: { topicId: t.id, status: { not: 'ARCHIVED' as any } }, select: { id: true, name: true, type: true, definition: true }, orderBy: { createdAt: 'asc' } });
  const sorted = [...rules].sort((a, b) => (order.indexOf(a.id) + 1 || 1e9) - (order.indexOf(b.id) + 1 || 1e9));
  return { name: t.name, ...exportDmn({ id: t.id, name: t.name }, sorted as any) };
}
