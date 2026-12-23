// A product run beside the system it replaces. The old system goes on deciding. Its requests and answers come in (by API,
// or as a file), the approved content of the product answers the same requests as a rehearsal (nothing is sent, written or
// counted as a live decision), and the two answers are compared. A person says who is right about each difference; after a
// change is approved the kept requests are run again.
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEditItem, assertProjectAccess } from '../services/_access.js';
import { assertViewItem } from '../services/view.js';
import type { AuthUser } from '../middleware/auth.js';
import { sameValue } from './migrate/index.js';

export type Pair = { theirs: string; ours: string; tolerance?: number; values?: Record<string, string> };
export type Diff = { field: string; theirs: any; ours: any };
export type Item = { key?: string; at?: string; input: any; answer: any };
const MAX_ITEMS = 500, VERDICTS = ['ours', 'theirs', 'agreed'] as const;
export type Verdict = typeof VERDICTS[number];

// ---- comparing two answers
const isPlain = (v: any) => !!v && typeof v === 'object' && !Array.isArray(v);
/** { a: { b: 1 } } → { "a.b": 1 } */
export const leaves = (o: any, at = ''): Record<string, any> => Object.entries(o || {}).reduce((a, [k, v]) => Object.assign(a, isPlain(v) ? leaves(v, `${at}${k}.`) : { [at + k]: v }), {} as Record<string, any>);
const read = (o: any, p: string) => (isPlain(o) && Object.prototype.hasOwnProperty.call(o, p) ? o[p] : p.split('.').reduce((x: any, k) => (x === null || x === undefined ? undefined : x[k]), o));
const numeric = (v: any) => v !== null && v !== '' && typeof v !== 'boolean' && !Array.isArray(v) && !isNaN(Number(v));
/** What differs. Every value the old system gave is compared; a blank one asks for a blank one. */
export function compareAnswers(theirs: any, ours: any, pairs: Pair[] = [], ignore: string[] = []): Diff[] {
  const out: Diff[] = [];
  for (const [field, was] of Object.entries(leaves(theirs))) {
    if (ignore.includes(field)) continue; const p = pairs.find(x => x.theirs === field); const got = read(ours, p?.ours || field);
    const want = p?.values && was !== null && was !== undefined && Object.prototype.hasOwnProperty.call(p.values, String(was)) ? p.values[String(was)] : was;
    const same = Array.isArray(want) && Array.isArray(got) ? JSON.stringify([...want].map(String).sort()) === JSON.stringify([...got].map(String).sort())
      : p?.tolerance && numeric(want) && numeric(got) ? Math.abs(Number(want) - Number(got)) <= p.tolerance + 1e-9 : sameValue(field, got, want);
    if (!same) out.push({ field, theirs: was ?? null, ours: got === undefined ? null : got });
  }
  return out;
}

// ---- the set-up
const topicOf = async (id: string) => { const t = await prisma.topic.findFirst({ where: { id, deletedAt: null }, select: { id: true, name: true, projectId: true } }); if (!t) throw new NotFoundError('Product'); return t; };
function setup(body: any) {
  const pairs = Array.isArray(body?.pairs) ? body.pairs.slice(0, 200).map((p: any) => ({ theirs: String(p?.theirs || '').trim(), ours: String(p?.ours || '').trim(), ...(Number(p?.tolerance) > 0 && { tolerance: Number(p.tolerance) }), ...(isPlain(p?.values) && Object.keys(p.values).length && { values: Object.fromEntries(Object.entries(p.values).slice(0, 200).map(([k, v]) => [k, String(v)])) }) })).filter((p: Pair) => p.theirs) : undefined;
  if (pairs && new Set(pairs.map((p: Pair) => p.theirs)).size < pairs.length) throw new ValidationError('A name of the old system stands there twice');
  const keepDays = body?.keepDays === undefined ? undefined : Number(body.keepDays); if (keepDays !== undefined && !(Number.isInteger(keepDays) && keepDays >= 1 && keepDays <= 730)) throw new ValidationError('Keep the requests for 1 to 730 days');
  return { ...(pairs && { pairs: pairs.map((p: Pair) => ({ ...p, ours: p.ours || p.theirs })) }), ...(Array.isArray(body?.ignore) && { ignore: [...new Set(body.ignore.map((x: any) => String(x).trim()).filter(Boolean))].slice(0, 200) as string[] }), ...(keepDays && { keepDays }) };
}
const audit = async (projectId: string, user: AuthUser, action: string, topicId: string, detail: any) => (await import('../services/governance.service.js')).audit(projectId, user, action, 'topic', topicId, detail);
/** Start, or start again after an end; the answers kept so far stay. */
export async function start(topicId: string, body: any, user: AuthUser) {
  const t = await topicOf(topicId); await assertEditItem('topic', t.id, user); const s = setup(body);
  const now = { startedAt: new Date(), startedBy: user.email || user.userId, endedAt: null, endedBy: null };
  const r = await prisma.shadowRun.upsert({ where: { topicId: t.id }, create: { projectId: t.projectId, topicId: t.id, pairs: [], ignore: [], keepDays: 90, ...s, ...now }, update: { ...s, ...now } });
  await audit(t.projectId, user, 'shadow.start', t.id, { keepDays: r.keepDays }); return r;
}
export async function change(topicId: string, body: any, user: AuthUser) {
  const t = await topicOf(topicId); await assertEditItem('topic', t.id, user); await runOf(t.id);
  const r = await prisma.shadowRun.update({ where: { topicId: t.id }, data: setup(body) }); await audit(t.projectId, user, 'shadow.change', t.id, setup(body)); return r;
}
export async function end(topicId: string, user: AuthUser) {
  const t = await topicOf(topicId); await assertEditItem('topic', t.id, user); await runOf(t.id);
  const r = await prisma.shadowRun.update({ where: { topicId: t.id }, data: { endedAt: new Date(), endedBy: user.email || user.userId } }); await audit(t.projectId, user, 'shadow.end', t.id, {}); return r;
}
async function runOf(topicId: string) { const r = await prisma.shadowRun.findUnique({ where: { topicId } }); if (!r) throw new AppError('SHADOW_NOT_STARTED', 'This product is not run beside another system. Start it on the product\'s page "Beside the old system"', 409); return r; }

// ---- answering the same requests
const pairsOf = (r: any): Pair[] => (Array.isArray(r.pairs) ? r.pairs : []);
/** The approved content, read once for a list of requests. asOf: the day the old system decided, so a line valid from a later
 *  date does not answer for it. */
async function answering(topicId: string, projectId: string, userId?: string) {
  const { compileTopic } = await import('./topic-run.js'); const { rehearse } = await import('./reach-out.js'); const { underRecord } = await import('./decision-record.js'); const { callerText } = await import('./served.js');
  const c = await compileTopic(topicId, { serve: true }); const run = { projectId, ...(userId && { userId }) } as any;
  return async (input: any, asOf: Date): Promise<{ ours: any; error: string | null; ms: number }> => {
    const t0 = Date.now();
    try { const r: any = await rehearse(new Set<string>(), () => underRecord(null, () => c.decide(input, { asOf, run }))); return { ours: r.output ?? {}, error: null, ms: Date.now() - t0 }; }
    catch (e: any) { if (['NOT_PUBLISHED', 'NOT_FOUND'].includes(e?.code)) throw e; return { ours: null, error: callerText(e), ms: Date.now() - t0 }; }
  };
}
/** The database gives the keys of a kept object back in another order. */
const sameDiffs = (a: Diff[], b: Diff[]) => { const say = (ds: Diff[]) => JSON.stringify((ds || []).map(d => [d.field, d.theirs ?? null, d.ours ?? null].map(v => (isPlain(v) ? Object.entries(leaves(v)).sort() : v)))); return say(a) === say(b); };
const inTurns = async <T, R>(xs: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> => { const out: R[] = []; for (let i = 0; i < xs.length; i += n) out.push(...(await Promise.all(xs.slice(i, i + n).map(fn)))); return out; };
/** Requests go once they have been here longer than their product keeps them, also after the end. Counted from when they came in:
 *  a file may hold decisions of last year. */
export async function clean() {
  for (const r of await prisma.shadowRun.findMany({ select: { topicId: true, keepDays: true } })) await prisma.shadowAnswer.deleteMany({ where: { topicId: r.topicId, createdAt: { lt: new Date(Date.now() - r.keepDays * 86_400_000) } } });
}
let timer: NodeJS.Timeout | null = null;
export function startCleaner() { if (timer) return; const go = () => { clean().catch(e => console.error('[shadow] clean-up', e?.message || e)); }; go(); timer = setInterval(go, 3_600_000); timer.unref?.(); }
/** Take requests the old system decided, answer them too, compare, and keep both answers. Who may send is checked by the caller. */
export async function record(topicId: string, body: any, by: { userId?: string } = {}) {
  const t = await topicOf(topicId); const r = await runOf(t.id); if (r.endedAt) throw new AppError('SHADOW_ENDED', 'Running beside the old system has ended for this product', 409);
  const items: Item[] = Array.isArray(body?.items) ? body.items : [body]; if (!items.length || items.length > MAX_ITEMS) throw new ValidationError(`Send 1 to ${MAX_ITEMS} requests at a time`);
  const soon = Date.now() + 86_400_000; const seen = new Set<string>();
  const rows = items.map((x, i) => {
    const at = x?.at ? new Date(x.at) : new Date(); const n = items.length > 1 ? `Request ${i + 1}: ` : '';
    if (!isPlain(x?.input)) throw new ValidationError(`${n}"input" is missing: the data the old system decided on`); if (!isPlain(x?.answer) || !Object.keys(x.answer).length) throw new ValidationError(`${n}"answer" is missing: what the old system answered`);
    if (isNaN(at.getTime()) || at.getTime() > soon) throw new ValidationError(`${n}"at" is not a time in the past`);
    const key = x.key === undefined || x.key === null || x.key === '' ? null : String(x.key).slice(0, 200); if (key && seen.has(key)) throw new ValidationError(`${n}the key ${key} stands there twice`); if (key) seen.add(key);
    return { key, at, input: x.input, theirs: x.answer };
  });
  const answer = await answering(t.id, t.projectId, by.userId);
  const kept = await inTurns(rows, 8, async x => {
    const a = await answer(x.input, x.at); const diffs = a.error ? [] : compareAnswers(x.theirs, a.ours, pairsOf(r), r.ignore);
    const data = { at: x.at, input: x.input, theirs: x.theirs, ours: a.ours ?? Prisma.DbNull, diffs: diffs as any, same: !a.error && !diffs.length, error: a.error, ms: a.ms, comparedAt: new Date(), verdict: null, note: null, verdictBy: null, verdictAt: null };
    const row = x.key ? await prisma.shadowAnswer.upsert({ where: { topicId_key: { topicId: t.id, key: x.key } }, create: { topicId: t.id, key: x.key, ...data }, update: data, select: { id: true } }) : await prisma.shadowAnswer.create({ data: { topicId: t.id, ...data }, select: { id: true } });
    return { id: row.id, ...(x.key && { key: x.key }), same: data.same, ...(diffs.length && { differences: diffs }), ...(a.error && { error: a.error }) };
  });
  const same = kept.filter(k => k.same).length; return { kept: kept.length, same, different: kept.filter(k => !k.same && !k.error).length, failed: kept.filter(k => k.error).length, items: kept };
}
/** A file of the old system's decisions, read into requests: input columns, and its answers under "Expected …" or a heading
 *  Results. Nothing is kept yet: the page sends them on in parts (take), so a long file neither runs into a time limit nor hides how far it is. */
export async function readFile(topicId: string, body: { base64?: string; fileName?: string; at?: string }, user: AuthUser): Promise<{ items: Item[] }> {
  const t = await topicOf(topicId); await assertEditItem('topic', t.id, user); await runOf(t.id); if (!body.base64) throw new ValidationError('Choose a file');
  const { casesFrom, workbookText, isWorkbook } = await import('./migrate/excel.js'); const buf = Buffer.from(body.base64, 'base64'); let cases: { name?: string; key?: string; at?: string; input: any; expected?: any; answer?: any }[];
  if (isWorkbook(buf, body.fileName)) cases = casesFrom(await workbookText(buf, body.fileName));
  else { try { const j = JSON.parse(buf.toString('utf8')); cases = Array.isArray(j) ? j : j.items || j.cases; if (!Array.isArray(cases)) throw 0; } catch { throw new ValidationError('The file is neither an Excel workbook, a CSV file nor a JSON list'); } }
  if (!cases.length) throw new ValidationError('No request was found in the file'); if (cases.length > 20_000) throw new ValidationError(`The file has ${cases.length} requests. Send at most 20,000 at a time`);
  const count = new Map<string, number>(); const named = cases.map(c => c.key ?? c.name).filter(Boolean).map(String); for (const n of named) count.set(n, (count.get(n) || 0) + 1);
  // "Case 1" was made up here: only the numbers of the file itself may take the place of an earlier request
  const items = cases.map(c => { const k = c.key ?? c.name; return { ...(k && !/^Case \d+$/.test(String(k)) && count.get(String(k)) === 1 && { key: String(k) }), ...((c.at || body.at) && { at: c.at || body.at }), input: c.input, answer: c.answer ?? c.expected }; });
  await audit(t.projectId, user, 'shadow.upload', t.id, { file: body.fileName || null, requests: items.length }); return { items };
}
/** Requests a person sends from the page. */
export async function take(topicId: string, body: any, user: AuthUser) {
  const t = await topicOf(topicId); await assertEditItem('topic', t.id, user); const { items, ...n } = await record(t.id, body, { userId: user.userId }); return n;
}
/** Answer kept requests again with what is approved now, 100 at a time; the caller goes on with `next`. */
export async function again(topicId: string, body: { after?: string; all?: boolean }, user: AuthUser) {
  const t = await topicOf(topicId); await assertEditItem('topic', t.id, user); const r = await runOf(t.id);
  const rows = await prisma.shadowAnswer.findMany({ where: { topicId: t.id, ...(body?.after && { id: { gt: String(body.after) } }), ...(!body?.all && { same: false }) }, orderBy: { id: 'asc' }, take: 100 });
  let same = 0; const answer = rows.length ? await answering(t.id, t.projectId, user.userId) : null!;
  await inTurns(rows, 8, async x => {
    const a = await answer(x.input, x.at); const diffs = a.error ? [] : compareAnswers(x.theirs, a.ours, pairsOf(r), r.ignore); const ok = !a.error && !diffs.length; if (ok) same++;
    // what a person said about a difference holds as long as it is that difference
    const kept = !ok && sameDiffs(diffs, x.diffs as any) && (a.error || null) === x.error;
    await prisma.shadowAnswer.update({ where: { id: x.id }, data: { ours: a.ours ?? Prisma.DbNull, diffs: diffs as any, same: ok, error: a.error, ms: a.ms, comparedAt: new Date(), ...(!kept && { verdict: null, note: null, verdictBy: null, verdictAt: null }) } });
  });
  return { done: rows.length, same, next: rows.length === 100 ? rows[99].id : null };
}

// ---- reading and settling
export type DayRow = { day: string; total: number; same: number; settled: number; tofix: number; failed: number };
export const totalsOf = (days: DayRow[]) => { const s = days.reduce((a, d) => ({ total: a.total + d.total, same: a.same + d.same, settled: a.settled + d.settled, tofix: a.tofix + d.tofix, failed: a.failed + d.failed }), { total: 0, same: 0, settled: 0, tofix: 0, failed: 0 }); return { ...s, open: s.total - s.same - s.settled - s.tofix }; };
/** No number of days: everything that is kept. */
const since = (days: any) => (Number(days) > 0 ? new Date(Date.now() - Math.min(36_500, Number(days)) * 86_400_000) : new Date(0));
/** Two numbers are told apart as higher and lower; other values as they are. */
const SIDE = Prisma.sql`CASE WHEN jsonb_typeof(d->'theirs') = 'number' AND jsonb_typeof(d->'ours') = 'number' THEN CASE WHEN (d->>'ours')::numeric > (d->>'theirs')::numeric THEN 'higher' ELSE 'lower' END END`;
export async function overview(topicId: string, q: { days?: any }, user: AuthUser) {
  const t = await topicOf(topicId); await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user); const run = await prisma.shadowRun.findUnique({ where: { topicId: t.id } });
  if (!run) return { run: null, totals: totalsOf([]), days: [], patterns: [], fields: [] };
  const from = since(q.days); const tz = process.env.TZ || 'Asia/Bangkok';
  const [days, patterns, fields] = await Promise.all([
    prisma.$queryRaw<DayRow[]>`SELECT to_char(at AT TIME ZONE 'UTC' AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day, count(*)::int AS total, (count(*) FILTER (WHERE same))::int AS same, (count(*) FILTER (WHERE NOT same AND verdict IN ('ours', 'agreed')))::int AS settled, (count(*) FILTER (WHERE NOT same AND verdict = 'theirs'))::int AS tofix, (count(*) FILTER (WHERE error IS NOT NULL))::int AS failed FROM shadow_answers WHERE "topicId" = ${t.id} AND at >= ${from} GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw<any[]>`SELECT field, side, CASE WHEN side IS NULL THEN theirs END AS theirs, CASE WHEN side IS NULL THEN ours END AS ours, count(*)::int AS n, (count(*) FILTER (WHERE verdict IS NULL))::int AS open, (count(*) FILTER (WHERE verdict IS NULL AND alone))::int AS alone, avg(gap)::float8 AS gap FROM (SELECT d->>'field' AS field, ${SIDE} AS side, d->>'theirs' AS theirs, d->>'ours' AS ours, verdict, jsonb_array_length(diffs) = 1 AS alone, CASE WHEN jsonb_typeof(d->'theirs') = 'number' AND jsonb_typeof(d->'ours') = 'number' THEN (d->>'ours')::numeric - (d->>'theirs')::numeric END AS gap FROM shadow_answers, jsonb_array_elements(diffs) d WHERE "topicId" = ${t.id} AND at >= ${from} AND NOT same) x GROUP BY 1, 2, 3, 4 ORDER BY n DESC, field LIMIT 100`,
    prisma.$queryRaw<{ field: string; n: number }[]>`SELECT d->>'field' AS field, count(*)::int AS n FROM shadow_answers, jsonb_array_elements(diffs) d WHERE "topicId" = ${t.id} AND at >= ${from} AND NOT same GROUP BY 1 ORDER BY n DESC LIMIT 100`,
  ]);
  return { run, totals: totalsOf(days), days, patterns, fields };
}
const SHOW: Record<string, any> = { open: { same: false, verdict: null }, settled: { same: false, verdict: { in: ['ours', 'agreed'] } }, tofix: { same: false, verdict: 'theirs' }, failed: { error: { not: null } }, same: { same: true }, all: {} };
export async function rows(topicId: string, q: { show?: string; field?: string; key?: string; days?: any; page?: any }, user: AuthUser) {
  const t = await topicOf(topicId); await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user); const page = Math.max(0, Number(q.page) || 0), size = 50;
  const where: any = { topicId: t.id, at: { gte: since(q.days) }, ...(SHOW[q.show || 'open'] || SHOW.open), ...(q.key && { key: { contains: String(q.key), mode: 'insensitive' } }), ...(q.field && { diffs: { array_contains: [{ field: String(q.field) }] } }) };
  const [total, list] = await Promise.all([prisma.shadowAnswer.count({ where }), prisma.shadowAnswer.findMany({ where, orderBy: [{ at: 'desc' }, { id: 'desc' }], skip: page * size, take: size, select: { id: true, key: true, at: true, same: true, diffs: true, error: true, verdict: true, note: true, verdictBy: true, verdictAt: true } })]);
  return { total, page, size, rows: list };
}
const rowOf = async (topicId: string, id: string) => { const x = await prisma.shadowAnswer.findFirst({ where: { id, topicId } }); if (!x) throw new NotFoundError('Request'); return x; };
const inputsSeen = async (user: AuthUser, topicId: string) => { const { areaOf, capable } = await import('../services/access.service.js'); return (await capable(user, 'view_inputs', { ...(await areaOf('topic', topicId)), resourceType: 'topic', resourceId: topicId })).allowed; };
export async function row(topicId: string, id: string, user: AuthUser) {
  const t = await topicOf(topicId); await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user); const x = await rowOf(t.id, id); const seen = await inputsSeen(user, t.id);
  return { ...x, input: seen ? x.input : null, inputHidden: !seen };
}
/** Say who is right: about one request, or about every open request whose only difference is this one. */
export async function settle(topicId: string, body: { ids?: string[]; pattern?: { field: string; side?: string | null; theirs?: string | null; ours?: string | null }; verdict: Verdict | null; note?: string; days?: any }, user: AuthUser) {
  const t = await topicOf(topicId); await assertEditItem('topic', t.id, user); if (body.verdict !== null && !VERDICTS.includes(body.verdict as any)) throw new ValidationError('Say who is right: ours, theirs or agreed');
  const said = body.verdict ? { verdict: body.verdict, note: String(body.note || '').trim().slice(0, 1000) || null, verdictBy: user.email || user.userId, verdictAt: new Date() } : { verdict: null, note: null, verdictBy: null, verdictAt: null }; let n = 0;
  if (Array.isArray(body.ids) && body.ids.length) n = (await prisma.shadowAnswer.updateMany({ where: { topicId: t.id, same: false, id: { in: body.ids.slice(0, 500).map(String) } }, data: said })).count;
  else if (body.pattern?.field) {
    const p = body.pattern; const is = p.side ? Prisma.sql`${SIDE} = ${p.side}` : Prisma.sql`${SIDE} IS NULL AND d->>'theirs' IS NOT DISTINCT FROM ${p.theirs ?? null} AND d->>'ours' IS NOT DISTINCT FROM ${p.ours ?? null}`;
    n = await prisma.$executeRaw`UPDATE shadow_answers a SET verdict = ${said.verdict}, note = ${said.note}, "verdictBy" = ${said.verdictBy}, "verdictAt" = ${said.verdictAt} FROM (SELECT id, diffs->0 AS d FROM shadow_answers WHERE "topicId" = ${t.id} AND NOT same AND verdict IS NULL AND at >= ${since(body.days)} AND jsonb_array_length(diffs) = 1) x WHERE a.id = x.id AND d->>'field' = ${p.field} AND ${is}`;
  } else throw new ValidationError('Choose the requests');
  await audit(t.projectId, user, 'shadow.settle', t.id, { verdict: said.verdict, note: said.note, requests: n, ...(body.pattern && { pattern: body.pattern }) }); return { requests: n };
}
/** Requests as test cases of the product: the answer that was found right is what is expected, in the words of the product. */
export async function toCases(topicId: string, body: { ids: string[] }, user: AuthUser) {
  const t = await topicOf(topicId); const r = await runOf(t.id); if (!(await inputsSeen(user, t.id))) throw new AppError('FORBIDDEN', 'You may not see the data of these requests', 403);
  const xs = await prisma.shadowAnswer.findMany({ where: { topicId: t.id, id: { in: (body.ids || []).slice(0, 200).map(String) } } }); if (!xs.length) throw new ValidationError('Choose the requests');
  // what is expected is the answer that was found right: ours where a person said so, else the old one
  const right = (x: any) => { const old = leaves(x.theirs); if (x.verdict === 'ours' || x.verdict === 'agreed') for (const d of x.diffs as Diff[]) old[d.field] = { ours: d.ours }; return old; };
  const word = (field: string, v: any) => { const p = pairsOf(r).find(x => x.theirs === field); return [p?.ours || field, isPlain(v) ? v.ours : p?.values?.[String(v)] ?? v]; };
  return (await import('./topic-run.js')).importCases({ topicId: t.id, rows: xs.map(x => ({ name: `Old system ${x.key || x.at.toISOString().slice(0, 16).replace('T', ' ')} ${x.key ? '' : x.id.slice(-4)}`.trim(), input: x.input, expected: Object.fromEntries(Object.entries(right(x)).filter(([f, v]) => !r.ignore.includes(f) && v !== null && v !== '' && !(isPlain(v) && v.ours === null)).map(([f, v]) => word(f, v))) })) }, user);
}
/** The differences as a workbook, without the data of the requests. */
export async function workbook(topicId: string, q: { days?: any }, user: AuthUser): Promise<Buffer> {
  const t = await topicOf(topicId); await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user); const { areaOf, assertCapable } = await import('../services/access.service.js'); await assertCapable(user, 'export_data', { ...(await areaOf('topic', t.id)), resourceType: 'topic', resourceId: t.id });
  const list = await prisma.shadowAnswer.findMany({ where: { topicId: t.id, same: false, at: { gte: since(q.days) } }, orderBy: { at: 'desc' }, take: 50_000, select: { key: true, at: true, diffs: true, error: true, verdict: true, note: true, verdictBy: true } });
  const ExcelJS = (await import('exceljs')).default; const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Differences'); ws.addRow(['Request', 'Decided at', 'Result', 'Old system', 'XRules', 'Who is right', 'Note', 'Said by']);
  const show = (v: any) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : v); const safe = (v: any) => (typeof v === 'string' && /^[=+\-@]/.test(v) ? `'${v}` : v); const SAID: Record<string, string> = { ours: 'XRules', theirs: 'Old system', agreed: 'Accepted' };
  for (const x of list) for (const d of (x.error ? [{ field: 'No decision', theirs: '', ours: x.error }] : (x.diffs as any[]))) ws.addRow([x.key || '', x.at, d.field, show(d.theirs), show(d.ours), SAID[x.verdict || ''] || '', x.note || '', x.verdictBy || ''].map(safe));
  ws.columns.forEach(c => { c.width = 22; }); ws.getRow(1).font = { bold: true }; return Buffer.from(await wb.xlsx.writeBuffer());
}
