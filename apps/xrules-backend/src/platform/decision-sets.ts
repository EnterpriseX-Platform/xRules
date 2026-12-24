// Recorded live decisions of a product, saved to work with: as a data set (a time, outcomes, reasons) and, chosen one by one, as test cases that expect
// what was answered. Only decisions of the product called by itself: its request is the request of the product. A call through a flow or a published API sends
// another one, which the flow turns into it. Personal data no rule reads is hidden; what a rule reads stays, and the answer names it (`kept`).
// Who may read what is made here, and what leaves the installation: decision-cases.ts. When it goes again: decision-cleanup.ts.
import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import type { AuthUser } from '../middleware/auth.js';
import { AppError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { assertEdit, assertEditItem, assertProjectAccess } from '../services/_access.js';
import { pathsOf } from '../services/expr.js';
import { decisionDateIn } from '../services/table-eval.js';
import { assertViewItem } from '../services/view.js';
import { DECISION_CASES, changeOrigin, changeOriginIn, holdSet, originOf, productsOf, readable, rowKey, type CaseSource, type Span } from './decision-cases.js';
import { forgetCopies, goneOf } from './decision-cleanup.js';
import { zoneOf } from './decision-day.js';
import { range } from './explore.js';
import { matches, type NamedSegment } from './segment-match.js';
import { named } from './segments.js';
import { dayOf, hide, readsIn, type Reads } from './shadow.js';
import { maskRow } from './sim-agg.js';

export const MAX_CASES = 200;
export const MAX_ROWS = 20_000;
const ROWS = 5_000, DAYS = 366, PAGE = 2_000, CHUNK = 500;
/** So many decisions of the time are looked at, the newest first. */
const LOOKED = 100_000;

const blank = (v: any) => v === null || v === undefined || v === '';
const text = (v: any) => (blank(v) ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
/** The outcome and the first reason of an answer, by the names Explore gives them (explore.ts, outcomeOf and reasonOf). */
export function seenAs(output: any): { outcome: string; reason: string } {
  const o = output && typeof output === 'object' ? output : {}, b = o.body && typeof o.body === 'object' ? o.body : {};
  const passed = [o.passed, b.passed].map(text);
  return { outcome: text(o.outcome) ?? text(b.outcome) ?? (passed.includes('false') ? 'fail' : passed.includes('true') ? 'pass' : 'ok'), reason: text(o.reason) ?? text(Array.isArray(o.reasons) ? o.reasons[0] : null) ?? text(b.reason) ?? '—' };
}
/** The calls of the product itself that were answered. Prisma where. */
const direct = (t: { id: string; projectId: string }) => ({ projectId: t.projectId, ruleId: null, flowId: null, targetType: { in: ['topic', 'release'] }, status: 'SUCCESS' as const, lineage: { path: ['topicId'], equals: t.id } });

/** The product, for somebody who may keep the copy where it goes, may open the product and may see the data its decisions were made on. */
async function productFor(id: unknown, user: AuthUser, as: 'set' | 'cases') {
  const t = await prisma.topic.findFirst({ where: { id: String(id ?? ''), deletedAt: null }, select: { id: true, name: true, projectId: true, settings: true } }); if (!t) throw new NotFoundError('Product');
  // the organization that is open to the person now, as for an address that names the product itself (middleware/tenant.ts)
  const p = await assertProjectAccess(t.projectId, user), org = (user as any).tenant?.id; if (org && org !== p.workspaceId) throw new NotFoundError('Product');
  await (as === 'set' ? assertEdit(t.projectId, user, 'data') : assertEditItem('topic', t.id, user));
  await assertViewItem('topic', t.id, user);
  if (!(await readable([t.id], user)).has(t.id)) throw new ForbiddenError('You may not see the data of these decisions');
  return t;
}
type Product = Awaited<ReturnType<typeof productFor>>;
type Kept = { id: string; createdAt: Date; input: any; output: any };

/** How a request is written into the copy: personal data hidden unless a rule reads it, and the day it was decided for. */
async function writer(t: Product, inputs: any[] | AsyncIterable<any[]>) {
  const known = new Set<string>(); const see = (list: any[]) => { for (const x of list) for (const p of pathsOf(x)) known.add(p); };
  if (Array.isArray(inputs)) see(inputs); else for await (const part of inputs) see(part);
  const reads = await readsIn(t.id, t.projectId, [...known]); const zone = await zoneOf(t.projectId); const kept = new Set<string>(), hidden = new Set<string>();
  const own = (t.settings || {}) as any, field = own.decisionDateField ? String(own.decisionDateField) : '';
  // no rule may read the field the product takes its day from, the product does: hidden, there is no day to decide for
  if (field) reads.paths.add(field.replace(/\[[^\]]*\]/g, '').replace(/\.\d+(?=\.|$)/g, '').trim());
  const input = (x: Kept) => {
    const out = hide(x.input ?? {}, reads, kept); for (const p of changed(x.input, out)) hidden.add(p);
    // it is run again on another day: without a day of its own it would be decided for that one
    return { ...out, ...(!own.decisionDate && !field && !decisionDateIn(x.input) && { _decisionDate: dayOf(x.createdAt, zone).toISOString().slice(0, 10) }) };
  };
  return { reads, kept, hidden, input };
}
/** The fields that were hidden, by their paths without the places in a list. */
function changed(was: any, now: any, at = ''): string[] {
  if (Array.isArray(was)) return was.flatMap((x, i) => changed(x, now?.[i], at));
  if (was && typeof was === 'object') return Object.keys(was).flatMap(k => changed(was[k], now?.[k], at ? `${at}.${k}` : k));
  return was === now ? [] : [at];
}
const DECISION = ['outcome', 'reason', 'reasons', 'decisionResult'];
/** What was answered, without the notes of the run (`_…`) and the sentence for the applicant. */
const answered = (t: Product, output: any): Record<string, any> => {
  const said = (t.settings as any)?.outputs?.reasonText; const o = output && typeof output === 'object' && !Array.isArray(output) ? output : {};
  return Object.fromEntries(Object.entries(o).filter(([k, v]) => !k.startsWith('_') && k !== 'reasonText' && k !== said && !blank(v)));
};
/** What a case expects: the values of the answer. Personal data in it goes unless a rule works it out: then it is a result, and it is named. */
function expected(t: Product, output: any, reads: Reads, kept: Set<string>, takes: (k: string) => boolean): Record<string, any> {
  return Object.fromEntries(Object.entries(answered(t, output)).filter(([k, v]) => {
    if (!takes(k)) return false; const personal = new Set<string>(); hide(v, { ...reads, whole: true }, personal, k); if (!personal.size) return true;
    const made = reads.makes.has(k) || reads.makes.has(k.split('.')[0]) || [...reads.makes].some(m => m.startsWith(`${k}.`)); if (made) personal.forEach(p => kept.add(p)); return made;
  }));
}
const audited = async (t: Product, user: AuthUser, action: string, type: string, id: string, meta: any) => (await import('../services/governance.service.js')).audit(t.projectId, user, action, type, id, meta);

// ---------------------------------------------------------------- a data set
const list = (v: any): string[] => [...new Set((Array.isArray(v) ? v : blank(v) ? [] : [v]).map(String))].slice(0, 200);
const whole = (v: any, usual: number, most: number, what: string) => { if (blank(v)) return usual; const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > most) throw new ValidationError(`${what} must be between 1 and ${most.toLocaleString('en-US')}`); return n; };

interface Asked { from: Date; to: Date; outcomes: string[]; reasons: string[]; segment?: NamedSegment; rows: number; pick: 'latest' | 'random'; seed: number }
/** Which decisions, the newest first. more = there may be others that fit. */
async function choose(t: Product, q: Asked) {
  const fit: { id: string; at: Date }[] = []; let looked = 0, more = false; let last: { id: string; createdAt: Date } | undefined;
  for (;;) {
    const page = await prisma.execution.findMany({ where: { ...direct(t), createdAt: { gte: q.from, lt: q.to }, ...(last && { OR: [{ createdAt: { lt: last.createdAt } }, { createdAt: last.createdAt, id: { lt: last.id } }] }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: PAGE, select: { id: true, createdAt: true, output: true, input: !!q.segment } });
    for (const e of page) { const s = seenAs(e.output); if ((!q.outcomes.length || q.outcomes.includes(s.outcome)) && (!q.reasons.length || q.reasons.includes(s.reason)) && (!q.segment || matches(q.segment.rules, e.input))) fit.push({ id: e.id, at: e.createdAt }); }
    looked += page.length; last = page[page.length - 1]; if (page.length < PAGE) break;
    if (looked >= LOOKED || (q.pick === 'latest' && fit.length > q.rows)) { more = true; break; }
  }
  if (q.pick === 'latest') return { chosen: fit.slice(0, q.rows), found: fit.length, more };
  // the same seed takes the same decisions of the same time
  const order = new Map(fit.map(x => [x.id, crypto.createHash('sha1').update(`${q.seed}|${x.id}`).digest('hex')]));
  const taken = new Set([...fit].sort((a, b) => (order.get(a.id)! < order.get(b.id)! ? -1 : 1)).slice(0, q.rows).map(x => x.id));
  return { chosen: fit.filter(x => taken.has(x.id)), found: fit.length, more };
}
/** The decisions in parts, in the order of the ids. One that was removed meanwhile is left out. */
async function* parts(t: Product, ids: string[]): AsyncGenerator<Kept[]> {
  for (let i = 0; i < ids.length; i += CHUNK) {
    const at = ids.slice(i, i + CHUNK); const by = new Map((await prisma.execution.findMany({ where: { ...direct(t), id: { in: at } }, select: { id: true, createdAt: true, input: true, output: true } })).map(e => [e.id, e as Kept]));
    yield at.flatMap(id => by.get(id) ?? []);
  }
}
async function* requests(from: AsyncIterable<Kept[]>) { for await (const part of from) yield part.map(x => x.input); }

export async function makeSet(body: any, user: AuthUser) {
  const t = await productFor(body?.topicId, user, 'set'); const name = String(body?.name ?? '').trim().slice(0, 200); if (!name) throw new ValidationError('Name the data set');
  const { from, to } = range({ from: blank(body.from) ? undefined : String(body.from), to: blank(body.to) ? undefined : String(body.to) });
  if (+to - +from > DAYS * 86_400_000) throw new ValidationError(`Choose at most ${DAYS} days`);
  if (!blank(body.pick) && !['latest', 'random'].includes(body.pick)) throw new ValidationError('pick must be latest or random');
  const seed = blank(body.seed) ? 42 : Number(body.seed); if (!Number.isInteger(seed)) throw new ValidationError('The seed must be a whole number');
  const q: Asked = { from, to, outcomes: list(body.outcomes), reasons: list(body.reasons), rows: whole(body.rows, ROWS, MAX_ROWS, 'Rows'), pick: body.pick === 'random' ? 'random' : 'latest', seed };
  if (!blank(body.segment)) [q.segment] = await named(t.projectId, [body.segment]);
  const { chosen, found, more } = await choose(t, q); if (!chosen.length) throw new ValidationError('No decision matches'); const ids = chosen.map(x => x.id);
  const w = await writer(t, requests(parts(t, ids)));
  const base = generateSlug(name); let slug = base, n = 1; while (await prisma.dataset.findUnique({ where: { projectId_slug: { projectId: t.projectId, slug } } })) slug = `${base}-${n++}`;   // never into one that is there: its rows are not decisions
  const asked = { from: from.toISOString(), to: to.toISOString(), outcomes: q.outcomes, reasons: q.reasons, ...(q.segment && { segment: { id: q.segment.id, name: q.segment.name } }), pick: q.pick, ...(q.pick === 'random' && { seed }) };
  // it says from the first moment whose decisions it holds, and before the first row where they are and of which days: a server that stops here leaves rows that still go (decision-cleanup.ts)
  const ds = await prisma.dataset.create({ data: { projectId: t.projectId, slug, name, format: 'snapshot', keyFields: [], createdBy: user.email || user.userId, origin: { kind: 'decisions', topicId: t.id, topic: t.name, ...asked } as any } });
  try {
    const snap = await prisma.datasetSnapshot.create({ data: { datasetId: ds.id, status: 'RUNNING', qualityReport: { decisions: true } } });
    await changeOrigin(ds.id, was => ({ ...was!, snapshotId: snap.id, found, more, oldest: chosen[chosen.length - 1].at.toISOString(), newest: chosen[0].at.toISOString() }));
    let rows = 0; const copied: { id: string }[] = [];
    for await (const part of parts(t, ids)) {
      if (!part.length) continue;
      await prisma.datasetRow.createMany({ data: part.map((x, i) => ({ snapshotId: snap.id, idx: rows + i, key: rowKey(x), data: w.input(x), answer: { ...seenAs(x.output), ...maskRow(answered(t, x.output), new Set()) } })) });
      rows += part.length; copied.push(...part.map(x => ({ id: x.id })));
    }
    if (!rows) throw new ValidationError('No decision matches');
    await prisma.datasetSnapshot.update({ where: { id: snap.id }, data: { status: 'VALIDATED', rowCount: rows } });
    if ((await goneOf(copied)).length || (await prisma.datasetRow.count({ where: { snapshotId: snap.id } })) !== rows) throw new AppError('CONFLICT', 'Some of these decisions were deleted while they were saved. Save them again', 409);
    const said = { hidden: [...w.hidden].sort(), kept: [...w.kept].sort() }; await changeOrigin(ds.id, was => ({ ...was!, rows: was!.rows ?? rows, ...said }));
    await (await import('../data/datasets-runtime.js')).activate(ds.id, snap.id);
    await audited(t, user, 'dataset.from_decisions', 'dataset', ds.id, { name, topicId: t.id, product: t.name, ...asked, rows, found });
    return { id: ds.id, slug, name, projectId: t.projectId, rows, found, more, ...said };
  } catch (e) { await prisma.dataset.delete({ where: { id: ds.id } }).catch(() => {}); throw e; }   // none is left by half
}

// ---------------------------------------------------------------- test cases
export async function makeCases(body: any, user: AuthUser) {
  const t = await productFor(body?.topicId, user, 'cases'); const ids = list(Array.isArray(body?.ids) ? body.ids : []);
  if (!Array.isArray(body?.ids) || !ids.length) throw new ValidationError('Choose the decisions'); if (body.ids.length > MAX_CASES) throw new ValidationError(`Choose at most ${MAX_CASES} decisions`);
  if (!blank(body.expect) && !['all', 'decision'].includes(body.expect)) throw new ValidationError('expect must be all or decision');
  const found = new Map((await prisma.execution.findMany({ where: { id: { in: ids } }, select: { id: true, createdAt: true, input: true, output: true, status: true, projectId: true, ruleId: true, flowId: true, targetType: true, lineage: true } })).map(e => [e.id, e]));
  const skipped: { id: string; why: string }[] = []; const good: Kept[] = [];
  for (const id of ids) {
    const e = found.get(id); const its = e && (e.lineage as any)?.topicId === t.id;
    // one of another product is not told apart from one that is not there
    const why = !e || !its ? 'It is not a decision of this product' : e.projectId !== t.projectId || e.ruleId || e.flowId || !['topic', 'release'].includes(String(e.targetType)) ? 'It was not a call of the product itself'
      : String(e.status) !== 'SUCCESS' ? 'It has no answer'
      // a case runs on the product, and that answers without the changes of the challenger
      : (e.lineage as any)?.arm === 'challenger' ? 'It was answered by the challenger of an experiment' : '';
    if (why) skipped.push({ id, why }); else good.push(e as Kept);
  }
  const w = await writer(t, good.map(x => x.input));
  // the word that names the side of an experiment is written by the experiment, never by a run of the product
  const sides = new Set((await prisma.experiment.findMany({ where: { topicId: t.id }, select: { settings: true } })).map(e => (e.settings as any)?.arm).filter(Boolean).map(String));
  const takes = (k: string) => (body.expect !== 'decision' || DECISION.includes(k)) && !sides.has(k);
  const rows = good.flatMap(x => {
    const exp = expected(t, x.output, w.reads, w.kept, takes); if (!Object.keys(exp).length) { skipped.push({ id: x.id, why: 'Its answer holds nothing to compare' }); return []; }
    const at = x.createdAt.toISOString(); const source: CaseSource = { kind: 'decision', executionId: x.id, at };
    return [{ name: `Decision ${at.slice(0, 16).replace('T', ' ')} ${x.id.slice(-6)}`, input: w.input(x), expected: exp, source }];
  });
  if (!rows.length) throw new ValidationError(ids.length === 1 ? `Nothing was saved: ${skipped[0].why.replace(/^I/, 'i')}` : 'None of these decisions can be saved as a test case', skipped.map(x => ({ message: `${x.id}: ${x.why}` })));
  const made = await (await import('./topic-run.js')).writeCases({ projectId: t.projectId, targetType: 'topic', targetId: t.id, rows });
  const gone = await goneOf(good); if (gone.length) await prisma.$transaction(tx => forgetCopies(tx, [t.projectId], gone.map(x => ({ id: x.id, createdAt: x.createdAt, lineage: { topicId: t.id } }))));
  await audited(t, user, 'case.from_decisions', 'topic', t.id, { ...made, name: t.name, cases: rows.slice(0, 50).map(r => r.name), skipped: skipped.length });
  if (gone.length) throw new AppError('CONFLICT', 'Some of these decisions were deleted while they were saved, and their test cases with them. The others were saved', 409);
  return { ...made, skipped, hidden: [...w.hidden].sort(), kept: [...w.kept].sort() };
}

// ---------------------------------------------------------------- rows made up from decisions
/** A large data set made up from a small one or from the cases of a product (simulation.ts, scaleDataset). It keeps the rows it started from, so where these are
 *  decisions it says so with its first row: the same people may open it, and it goes when they do. */
export async function scaleSet(data: any, user: AuthUser) {
  const p = await assertEdit(data.projectId, user, 'data'); const from = { ...data, projectId: p.id };
  // asked before the rows are read and when they are written: another decision may be saved as a case in between
  const seen = [await behind(from)]; let plain = false;
  return (await import('./simulation.js')).scaleDataset(from, user, {
    on: async (tx, datasetId, snapshotId) => {
      seen.push(await behind(from)); const spans = seen.flatMap(x => x.span ?? []); if (!spans.length) return; const days = spans.flatMap(x => [x.oldest, x.newest]).sort();
      const span: Span = { topics: [...new Set(spans.flatMap(x => x.topics))], oldest: days[0], newest: days[days.length - 1] };
      await changeOriginIn(tx, datasetId, was => {
        plain = !was; const topicId = was?.topicId ?? span.topics[0], others = [...new Set([...(was ? productsOf(was) : []), ...span.topics])].filter(id => id !== topicId);
        return { ...(was ?? { kind: 'made' as const }), topicId, ...(others.length && { with: others }), made: { ...was?.made, [snapshotId]: span } };
      });
    },
    // whoever deletes a decision from now on finds the mark; whoever did it before is seen here
    still: async () => {
      const ids = [...new Set(seen.flatMap(x => x.ids))], from = [...new Set(seen.flatMap(x => x.snapshotId ?? []))];
      if ((await goneOf(ids.map(id => ({ id })))).length || (await prisma.datasetSnapshot.count({ where: { id: { in: from } } })) < from.length) throw new AppError('CONFLICT', 'Some of the decisions behind these rows were deleted while the data set was made. Make it again', 409);
    },
    off: async (tx, datasetId, snapshotId) => {
      const o = originOf(await holdSet(tx, datasetId)); if (!o?.made?.[snapshotId]) return; delete o.made[snapshotId];
      await tx.dataset.update({ where: { id: datasetId }, data: { origin: plain && !Object.keys(o.made).length ? Prisma.DbNull : o as any } });   // the rows it had were no decisions
    },
  });
}
/** What rows are made up from: the time of the decisions behind them (null = none of them is one), the decisions as far as the rows name them, and else the rows themselves:
 *  those worked out from decisions are dropped as a whole when one of these is deleted. */
export async function behind(data: any): Promise<{ span: Span | null; ids: string[]; snapshotId?: string | null }> {
  const of = (topics: string[], days: (string | null | undefined)[]): Span | null => { const at = days.filter((x): x is string => !!x).sort(); return at.length ? { topics, oldest: at[0], newest: at[at.length - 1] } : null; };
  if (!data.fromDataset) {
    const its = (await prisma.testCase.findMany({ where: { ...DECISION_CASES(String(data.fromTopic)), deletedAt: null }, select: { source: true } })).map(c => c.source as any);
    return { span: of([String(data.fromTopic)], its.map(s => s?.at)), ids: its.map(s => String(s?.executionId)) };
  }
  const ds = await prisma.dataset.findFirst({ where: { projectId: String(data.projectId), slug: String(data.fromDataset) }, select: { origin: true, activeSnapshotId: true } }), o = originOf(ds); if (!ds || !o) return { span: null, ids: [] };
  const own = o.snapshotId && ds.activeSnapshotId === o.snapshotId ? await prisma.datasetRow.findMany({ where: { snapshotId: o.snapshotId }, select: { key: true } }) : [];
  return { span: of(productsOf(o), [o.oldest, o.newest, ...Object.values(o.made || {}).flatMap(x => [x.oldest, x.newest])]), ids: own.map(r => r.key.slice(r.key.indexOf('|') + 1)), snapshotId: ds.activeSnapshotId };
}
