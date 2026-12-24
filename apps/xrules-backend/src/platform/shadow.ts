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
import { stable } from '../services/live-version.js';
import { casesIn, sameValue } from './migrate/index.js';
import { getPath, isPersonalKey } from './sim-agg.js';
import { uncommented } from './live-use.js';
import { pathsOf } from '../services/expr.js';
import { dayIn, startOf, zoneOf, type Zone } from './decision-day.js';
import { answerKey, answersNow } from './answer-key.js';
import { giver } from './migrate/reconcile.js';
import { sheet } from '../utils/sheet-cell.js';
import { ratesOf, type FieldCount, type RuleCount } from './shadow-rates.js';

export type Pair = { theirs: string; ours: string; tolerance?: number; values?: Record<string, string> };
export type Diff = { field: string; theirs: any; ours: any };
export type Item = { key?: string; at?: string; input: any; answer: any };
const MAX_ITEMS = 500, VERDICTS = ['ours', 'theirs', 'agreed'] as const;
export type Verdict = typeof VERDICTS[number];

// ---- comparing two answers
const isPlain = (v: any) => !!v && typeof v === 'object' && !Array.isArray(v);
/** { a: { b: 1 } } → { "a.b": 1 } */
export const leaves = (o: any, at = ''): Record<string, any> => Object.entries(o || {}).reduce((a, [k, v]) => Object.assign(a, isPlain(v) ? leaves(v, `${at}${k}.`) : { [at + k]: v }), {} as Record<string, any>);
const own = (o: any, k: string) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
/** A result and the name it has in the answer: as it is written, else the one name that differs in capital letters only. */
function find(o: any, p: string): [name: string, value: any] {
  const v = own(o, p) ? o[p] : p.split('.').reduce((x: any, k) => (own(x, k) ? x[k] : undefined), o); if (v !== undefined) return [p, v];
  const all = leaves(o); const like = own(all, p) ? [p] : Object.keys(all).filter(k => k.toLowerCase() === p.toLowerCase());
  return like.length === 1 ? [like[0], all[like[0]]] : [p, undefined];
}
const numeric = (v: any) => (typeof v === 'number' || typeof v === 'string') && String(v).trim() !== '' && !isNaN(Number(v));
/** Two numbers are the same up to what a computer loses in a calculation, and up to what a person allowed. */
const near = (a: number, b: number, by = 0) => Math.abs(a - b) <= by + (Number.isInteger(a) && Number.isInteger(b) ? 0 : 1e-9 * Math.max(1, Math.abs(a)));
/** One item of a list as a text: 1 and "1" are the same, and the order of the keys of an object says nothing. */
const texts = (v: any): any => (Array.isArray(v) ? v.map(texts) : isPlain(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, texts(x)])) : String(v ?? ''));
const asText = (v: any): string => { const t = texts(v); return typeof t === 'string' ? t : JSON.stringify(stable(t)); };
/** What differs. Every value the old system gave is compared; a blank one asks for a blank one. */
export function compareAnswers(theirs: any, ours: any, pairs: Pair[] = [], ignore: string[] = []): Diff[] {
  const out: Diff[] = [];
  for (const [field, was] of Object.entries(leaves(theirs))) {
    if (ignore.includes(field)) continue; const p = pairs.find(x => x.theirs === field); const [, got] = find(ours, p?.ours || field);
    const want = p?.values && was !== null && was !== undefined && Object.prototype.hasOwnProperty.call(p.values, String(was)) ? p.values[String(was)] : was;
    const same = Array.isArray(want) && Array.isArray(got) ? JSON.stringify(want.map(asText).sort()) === JSON.stringify(got.map(asText).sort())
      : numeric(want) && numeric(got) ? near(Number(want), Number(got), p?.tolerance) : sameValue(field, got, want);
    if (!same) out.push({ field, theirs: was ?? null, ours: got === undefined ? null : got });
  }
  return out;
}
/** The answers of the old system that are compared. */
export const comparedFields = (theirs: any, ignore: string[] = []): string[] => Object.keys(leaves(theirs)).filter(f => !ignore.includes(f));
export type Moved = { field: string; was: any; now: any };
/** What the old system answers now and did not answer then: another value, one that is gone, one that is new. */
export function movedFields(was: any, now: any, ignore: string[] = []): Moved[] {
  const [a, b] = [leaves(was), leaves(now)]; const differ = new Set([...compareAnswers(was, now, [], ignore), ...compareAnswers(now, was, [], ignore)].map(d => d.field));
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(f => differ.has(f)).map(field => ({ field, was: a[field] ?? null, now: b[field] ?? null }));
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
/** Rules count in days: the day in the organization on which the old system decided, as "today" is in any other decision. */
export const dayOf = (at: Date, zone?: Zone) => dayIn(zone, at);
/** A time as it was sent; a day alone is that day here. */
export const timeOf = (v: any, zone?: Zone) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v).trim()) ? startOf(String(v).trim(), zone) : new Date(v));
type Answered = { ours: any; error: string | null; ms: number; /** missing when the run gave none */ trace?: any[] };
/** The approved content, read once for a list of requests. asOf: the day the old system decided, so a line valid from a later
 *  date does not answer for it. key: the mark of what answers (answer-key.ts); names: the words that receive the decision and the reasons. */
async function answering(topicId: string, projectId: string, userId?: string) {
  const { compileTopic } = await import('./topic-run.js'); const { rehearse } = await import('./reach-out.js'); const { underRecord } = await import('./decision-record.js'); const { callerText } = await import('./served.js');
  const c = await compileTopic(topicId, { serve: true }); const zone = await zoneOf(projectId); const run = { projectId, ...(userId && { userId }) } as any;
  // without a mark an answer is kept and compared; it does not count as one of what is approved now
  const key = c.plan ? await answerKey(c.topic as any, c.plan).catch((e: any) => { console.error('[shadow] mark of the answer', e?.message || e); return null; }) : null;
  const answer = async (input: any, at: Date): Promise<Answered> => {
    const t0 = Date.now();
    try { const r: any = await rehearse(new Set<string>(), () => underRecord(null, () => c.decide(input, { asOf: dayOf(at, zone), run }))); return { ours: r.output ?? {}, error: null, ms: Date.now() - t0, trace: r.trace }; }
    catch (e: any) { if (['NOT_PUBLISHED', 'NOT_FOUND'].includes(e?.code)) throw e; return { ours: null, error: callerText(e), ms: Date.now() - t0, ...(Array.isArray(e?.trace) && { trace: e.trace }) }; }
  };
  /** The answer beside the one of the old system, as it is kept. A request without an answer compares no field. */
  const judge = (theirs: any, a: Answered, r: { pairs: any; ignore: string[] }) => {
    const pairs = pairsOf(r), diffs = a.error ? [] : compareAnswers(theirs, a.ours, pairs, r.ignore), fields = a.error ? [] : comparedFields(theirs, r.ignore);
    const rules = Object.fromEntries(fields.map(f => [f, giver(a.trace, find(a.ours, pairs.find(p => p.theirs === f)?.ours || f)[0], a.ours, c.set.outputs)]));
    return { ours: a.ours ?? Prisma.DbNull, diffs: diffs as any, same: !a.error && !diffs.length, error: a.error, ms: a.ms, fields, rules, answeredBy: key, comparedAt: new Date() };
  };
  return { answer, judge };
}
/** The database gives the keys of a kept object back in another order. */
const sameDiffs = (a: Diff[], b: Diff[]) => { const say = (ds: Diff[]) => JSON.stringify((ds || []).map(d => [d.field, d.theirs ?? null, d.ours ?? null].map(v => (isPlain(v) ? Object.entries(leaves(v)).sort() : v)))); return say(a) === say(b); };
/** What a person said about a difference holds as long as it is that difference. */
const holds = (was: { diffs: any; error: string | null }, now: { same: boolean; diffs: Diff[]; error: string | null }) => !now.same && sameDiffs(now.diffs, was.diffs) && now.error === (was.error || null);
const UNSAID = { verdict: null, note: null, verdictBy: null, verdictAt: null };
const sameData = (a: any, b: any) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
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
  const soon = Date.now() + 86_400_000; const seen = new Set<string>(); const zone = await zoneOf(t.projectId);
  const rows = items.map((x, i) => {
    const at = x?.at ? timeOf(x.at, zone) : new Date(); const n = items.length > 1 ? `Request ${i + 1}: ` : '';
    if (!isPlain(x?.input)) throw new ValidationError(`${n}"input" is missing: the data the old system decided on`); if (!isPlain(x?.answer) || !Object.keys(x.answer).length) throw new ValidationError(`${n}"answer" is missing: what the old system answered`);
    if (isNaN(at.getTime()) || at.getTime() > soon) throw new ValidationError(`${n}"at" is not a time in the past`);
    const key = x.key === undefined || x.key === null || x.key === '' ? null : String(x.key).slice(0, 200); if (key && seen.has(key)) throw new ValidationError(`${n}the key ${key} stands there twice`); if (key) seen.add(key);
    return { key, at, input: x.input, theirs: x.answer };
  });
  const { answer, judge } = await answering(t.id, t.projectId, by.userId); const keys = rows.flatMap(x => x.key ?? []);
  const before = new Map((keys.length ? await prisma.shadowAnswer.findMany({ where: { topicId: t.id, key: { in: keys } }, select: { key: true, input: true, theirs: true, diffs: true, error: true, baseline: true, createdAt: true } }) : []).map(x => [x.key, x]));
  const kept = await inTurns(rows, 8, async x => {
    const data = { at: x.at, input: x.input, theirs: x.theirs, ...judge(x.theirs, await answer(x.input, x.at), r) }; const diffs: Diff[] = data.diffs;
    // sent again: it came in now, so it is kept as long as a new one; a request that says nothing new leaves alone what a person said
    const was = x.key ? before.get(x.key) : undefined; const asked = !!was && sameData(was.input, x.input), settled = asked && sameData(was!.theirs, x.theirs) && holds(was!, { ...data, diffs });
    // what the old system answered at the baseline goes with the request from now on: this answer takes the place of it. Another request under the same key has none
    // a baseline that was set while the requests were answered took the place of the one read before
    const from = asked ? (await prisma.shadowRun.findUnique({ where: { topicId: t.id }, select: { baselineAt: true } }))?.baselineAt ?? null : null, newer = +(from ?? 0) !== +(r.baselineAt ?? 0);
    const base = asked ? (newer ? null : was!.baseline) ?? (from && was!.createdAt <= from ? was!.theirs : null) : null, moved = base !== null && movedFields(base, x.theirs, r.ignore).length > 0;
    const row = x.key ? await prisma.shadowAnswer.upsert({ where: { topicId_key: { topicId: t.id, key: x.key } }, create: { topicId: t.id, key: x.key, ...data }, update: { ...data, baseline: base === null ? Prisma.DbNull : base as any, moved, createdAt: new Date(), ...(!settled && UNSAID) }, select: { id: true } }) : await prisma.shadowAnswer.create({ data: { topicId: t.id, ...data }, select: { id: true } });
    return { id: row.id, ...(x.key && { key: x.key }), same: data.same, ...(diffs.length && { differences: diffs }), ...(data.error && { error: data.error }) };
  });
  const same = kept.filter(k => k.same).length; return { kept: kept.length, same, different: kept.filter(k => !k.same && !k.error).length, failed: kept.filter(k => k.error).length, items: kept };
}
/** The day a request names itself, when it has come. */
async function dayNamed(input: any): Promise<string | undefined> {
  const { decisionDateIn, toDate } = await import('../services/table-eval.js'); const d = toDate(decisionDateIn(input));
  return d && +d <= Date.now() + 86_400_000 ? d.toISOString().slice(0, 10) : undefined;
}
/** A file of the old system's decisions, read into requests: input columns, and its answers under "Expected …" or a heading
 *  Results. Nothing is kept yet: the page sends them on in parts (take), so a long file neither runs into a time limit nor hides how far it is. */
export async function readFile(topicId: string, body: { base64?: string; fileName?: string; at?: string }, user: AuthUser): Promise<{ items: Item[] }> {
  const t = await topicOf(topicId); await assertEditItem('topic', t.id, user); await runOf(t.id); if (!body.base64) throw new ValidationError('Choose a file');
  const { workbookText, isWorkbook } = await import('./migrate/excel.js'); const buf = Buffer.from(body.base64, 'base64'); let cases: { name?: string; /** the name only counts the rows */ counted?: boolean; key?: string; at?: string; input: any; expected?: any; answer?: any }[];
  if (isWorkbook(buf, body.fileName)) cases = await casesIn(await workbookText(buf, body.fileName), t.projectId);
  else { try { const j = JSON.parse(buf.toString('utf8')); cases = Array.isArray(j) ? j : j.items || j.cases; if (!Array.isArray(cases)) throw 0; } catch { throw new ValidationError('The file is neither an Excel workbook, a CSV file nor a JSON list'); } }
  if (!cases.length) throw new ValidationError('No request was found in the file'); if (cases.length > 20_000) throw new ValidationError(`The file has ${cases.length} requests. Send at most 20,000 at a time`);
  const count = new Map<string, number>(); const nameOf = (c: typeof cases[number]) => c.key ?? (c.counted ? undefined : c.name); const named = cases.map(nameOf).filter(Boolean).map(String); for (const n of named) count.set(n, (count.get(n) || 0) + 1);
  // "Case 1" was made up here, and the next file counts its rows from 1 again: only the numbers of the old system itself may take the place of an earlier request
  const items = await Promise.all(cases.map(async c => { const k = nameOf(c); const at = c.at || (await dayNamed(c.input)) || body.at; return { ...(k && !/^Case \d+$/.test(String(k)) && count.get(String(k)) === 1 && { key: String(k) }), ...(at && { at }), input: c.input, answer: c.answer ?? c.expected }; }));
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
  let same = 0; if (!rows.length) return { done: 0, same, next: null }; const { answer, judge } = await answering(t.id, t.projectId, user.userId);
  await inTurns(rows, 8, async x => {
    const now = judge(x.theirs, await answer(x.input, x.at), r); const it = { id: x.id, createdAt: x.createdAt };
    // sent again meanwhile: the row holds another request or another answer by now, and this one says nothing about it
    const { count } = await prisma.shadowAnswer.updateMany({ where: it, data: { ...now, ...(!holds(x, now) && UNSAID) } }); if (count && now.same) same++;
    // which answers are not compared may be another list now; where a new baseline was set meanwhile nothing has moved
    const moved = !!x.baseline && movedFields(x.baseline, x.theirs, r.ignore).length > 0; if (moved !== x.moved) await prisma.shadowAnswer.updateMany({ where: { ...it, baseline: { not: Prisma.AnyNull } }, data: { moved } });
  });
  return { done: rows.length, same, next: rows.length === 100 ? rows[99].id : null };
}
/** From here on the old system is compared with itself as well: what it had answered by now is what its later answers to the same requests, sent
 *  again under their keys, are held against. */
export async function baseline(topicId: string, user: AuthUser) {
  const t = await topicOf(topicId); await assertEditItem('topic', t.id, user); await runOf(t.id); const baselineAt = new Date();
  await prisma.shadowRun.update({ where: { topicId: t.id }, data: { baselineAt, baselineBy: user.email || user.userId } });
  const { count } = await prisma.shadowAnswer.updateMany({ where: { topicId: t.id }, data: { baseline: Prisma.DbNull, moved: false } });
  await audit(t.projectId, user, 'shadow.baseline', t.id, { requests: count }); return { baselineAt, requests: count };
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
  if (!run) return { run: null, totals: totalsOf([]), days: [], patterns: [], fields: [], byField: [], byRule: [], counted: 0, moved: 0 };
  // the days are those of the organization, as the day a request is answered on (dayOf)
  const from = since(q.days); const tz = (await zoneOf(t.projectId)) || process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const window = { topicId: t.id, at: { gte: from } };
  const [days, patterns, fields, byField, byRule, counted, moved] = await Promise.all([
    prisma.$queryRaw<DayRow[]>`SELECT to_char(at AT TIME ZONE 'UTC' AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day, count(*)::int AS total, (count(*) FILTER (WHERE same))::int AS same, (count(*) FILTER (WHERE NOT same AND verdict IN ('ours', 'agreed')))::int AS settled, (count(*) FILTER (WHERE NOT same AND verdict = 'theirs'))::int AS tofix, (count(*) FILTER (WHERE error IS NOT NULL))::int AS failed FROM shadow_answers WHERE "topicId" = ${t.id} AND at >= ${from} GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw<any[]>`SELECT field, side, CASE WHEN side IS NULL THEN theirs END AS theirs, CASE WHEN side IS NULL THEN ours END AS ours, count(*)::int AS n, (count(*) FILTER (WHERE verdict IS NULL))::int AS open, (count(*) FILTER (WHERE verdict IS NULL AND alone))::int AS alone, avg(gap)::float8 AS gap FROM (SELECT d->>'field' AS field, ${SIDE} AS side, d->>'theirs' AS theirs, d->>'ours' AS ours, verdict, jsonb_array_length(diffs) = 1 AS alone, CASE WHEN jsonb_typeof(d->'theirs') = 'number' AND jsonb_typeof(d->'ours') = 'number' THEN (d->>'ours')::numeric - (d->>'theirs')::numeric END AS gap FROM shadow_answers, jsonb_array_elements(diffs) d WHERE "topicId" = ${t.id} AND at >= ${from} AND NOT same) x GROUP BY 1, 2, 3, 4 ORDER BY n DESC, field LIMIT 100`,
    prisma.$queryRaw<{ field: string; n: number }[]>`SELECT d->>'field' AS field, count(*)::int AS n FROM shadow_answers, jsonb_array_elements(diffs) d WHERE "topicId" = ${t.id} AND at >= ${from} AND NOT same GROUP BY 1 ORDER BY n DESC LIMIT 100`,
    prisma.$queryRaw<FieldCount[]>`SELECT f.field, count(*)::int AS total, (count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(a.diffs) d WHERE d->>'field' = f.field)))::int AS same FROM shadow_answers a, unnest(a.fields) AS f(field) WHERE a."topicId" = ${t.id} AND a.at >= ${from} AND a.error IS NULL GROUP BY 1`,
    prisma.$queryRaw<RuleCount[]>`SELECT r.rule, count(*)::int AS total, (count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(a.diffs) d WHERE d->>'field' = r.field)))::int AS same FROM shadow_answers a, jsonb_each_text(a.rules) AS r(field, rule) WHERE a."topicId" = ${t.id} AND a.at >= ${from} AND a.error IS NULL GROUP BY 1`,
    // the requests byField and byRule are made from: those from before it was kept which answers were compared are in the totals only
    prisma.shadowAnswer.count({ where: { ...window, error: null, fields: { isEmpty: false } } }), prisma.shadowAnswer.count({ where: { ...window, moved: true } }),
  ]);
  return { run, totals: totalsOf(days), days, patterns, fields, ...(await ratesOf(byField, byRule)), counted, moved };
}
const SHOW: Record<string, any> = { open: { same: false, verdict: null }, settled: { same: false, verdict: { in: ['ours', 'agreed'] } }, tofix: { same: false, verdict: 'theirs' }, failed: { error: { not: null } }, same: { same: true }, moved: { moved: true }, all: {} };
export async function rows(topicId: string, q: { show?: string; field?: string; key?: string; days?: any; page?: any }, user: AuthUser) {
  const t = await topicOf(topicId); await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user); const page = Math.max(0, Number(q.page) || 0), size = 50;
  const where: any = { topicId: t.id, at: { gte: since(q.days) }, ...(SHOW[q.show || 'open'] || SHOW.open), ...(q.key && { key: { contains: String(q.key), mode: 'insensitive' } }), ...(q.field && { diffs: { array_contains: [{ field: String(q.field) }] } }) };
  const [total, list] = await Promise.all([prisma.shadowAnswer.count({ where }), prisma.shadowAnswer.findMany({ where, orderBy: [{ at: 'desc' }, { id: 'desc' }], skip: page * size, take: size, select: { id: true, key: true, at: true, same: true, diffs: true, error: true, verdict: true, note: true, verdictBy: true, verdictAt: true, moved: true, ...(q.show === 'moved' && { theirs: true, baseline: true }) } })]);
  if (q.show !== 'moved') return { total, page, size, rows: list };
  const ignore = (await prisma.shadowRun.findUnique({ where: { topicId: t.id }, select: { ignore: true } }))?.ignore;
  return { total, page, size, rows: list.map(({ theirs, baseline: was, ...x }: any) => ({ ...x, changes: movedFields(was, theirs, ignore) })) };
}
const rowOf = async (topicId: string, id: string) => { const x = await prisma.shadowAnswer.findFirst({ where: { id, topicId } }); if (!x) throw new NotFoundError('Request'); return x; };
const inputsSeen = async (user: AuthUser, topicId: string) => { const { areaOf, capable } = await import('../services/access.service.js'); return (await capable(user, 'view_inputs', { ...(await areaOf('topic', topicId)), resourceType: 'topic', resourceId: topicId })).allowed; };
export async function row(topicId: string, id: string, user: AuthUser) {
  const t = await topicOf(topicId); await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user); const x = await rowOf(t.id, id); const seen = await inputsSeen(user, t.id);
  return { ...x, input: seen ? x.input : null, inputHidden: !seen };
}
/** The steps of one request as what is approved now takes it, on the day of the request. Nothing is kept: the answer may be another one than the
 *  one that was compared, and then sameAsKept says so. */
export async function trace(topicId: string, id: string, user: AuthUser) {
  const t = await topicOf(topicId); await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user); const x = await rowOf(t.id, id);
  if (!(await inputsSeen(user, t.id))) throw new AppError('FORBIDDEN', 'You may not see the data of this request', 403);   // the steps show it
  const a = await (await answering(t.id, t.projectId, user.userId)).answer(x.input, x.at); const { productTrace } = await import('./decision-record.js');
  return { at: x.at, answer: a.ours, error: a.error, steps: productTrace(a.trace), sameAsKept: a.error ? a.error === x.error : !x.error && sameData(x.ours, a.ours) };
}
/** How often the kept requests got the same answer from what is approved now. older: answered by something else before, not counted. since: when
 *  the oldest counted one was compared, because what a service outside answers can have changed after that. release: the one that is live and
 *  answered, when there is one. null = not run beside another system. */
export async function matchNow(topicId: string): Promise<{ total: number; right: number; older: number; since: Date | null; release?: string } | null> {
  if (!(await prisma.shadowRun.findUnique({ where: { topicId }, select: { id: true } }))) return null;
  const now = await answersNow(topicId), all = await prisma.shadowAnswer.count({ where: { topicId } }); const release = now?.release ? { release: now.release } : {}; if (!now || !all) return { total: 0, right: 0, older: all, since: null, ...release };
  const mine = { topicId, answeredBy: now.key };
  const [total, right, first] = await Promise.all([prisma.shadowAnswer.count({ where: mine }), prisma.shadowAnswer.count({ where: { ...mine, OR: [{ same: true }, { verdict: { in: ['ours', 'agreed'] } }] } }), prisma.shadowAnswer.findFirst({ where: mine, orderBy: { comparedAt: 'asc' }, select: { comparedAt: true } })]);
  return { total, right, older: all - total, since: first?.comparedAt ?? null, ...release };
}
/** Say who is right: about one request, or about every open request whose only difference is this one. */
export async function settle(topicId: string, body: { ids?: string[]; pattern?: { field: string; side?: string | null; theirs?: string | null; ours?: string | null }; verdict: Verdict | null; note?: string; days?: any }, user: AuthUser) {
  const t = await topicOf(topicId); await assertEditItem('topic', t.id, user); if (body.verdict !== null && !VERDICTS.includes(body.verdict as any)) throw new ValidationError('Say who is right: ours, theirs or agreed');
  const said = body.verdict ? { verdict: body.verdict, note: String(body.note || '').trim().slice(0, 1000) || null, verdictBy: user.email || user.userId, verdictAt: new Date() } : UNSAID; let n = 0;
  if (Array.isArray(body.ids) && body.ids.length) n = (await prisma.shadowAnswer.updateMany({ where: { topicId: t.id, same: false, id: { in: body.ids.slice(0, 500).map(String) } }, data: said })).count;
  else if (body.pattern?.field) {
    const p = body.pattern; const is = p.side ? Prisma.sql`${SIDE} = ${p.side}` : Prisma.sql`${SIDE} IS NULL AND d->>'theirs' IS NOT DISTINCT FROM ${p.theirs ?? null} AND d->>'ours' IS NOT DISTINCT FROM ${p.ours ?? null}`;
    n = await prisma.$executeRaw`UPDATE shadow_answers a SET verdict = ${said.verdict}, note = ${said.note}, "verdictBy" = ${said.verdictBy}, "verdictAt" = ${said.verdictAt} FROM (SELECT id, diffs->0 AS d FROM shadow_answers WHERE "topicId" = ${t.id} AND NOT same AND verdict IS NULL AND at >= ${since(body.days)} AND jsonb_array_length(diffs) = 1) x WHERE a.id = x.id AND d->>'field' = ${p.field} AND ${is}`;
  } else throw new ValidationError('Choose the requests');
  await audit(t.projectId, user, 'shadow.settle', t.id, { verdict: said.verdict, note: said.note, requests: n, ...(body.pattern && { pattern: body.pattern }) }); return { requests: n };
}
// ---- which fields of a request the product reads
/** paths: read from the request itself. near: read from what a step was handed, which may be a part of the request under another name.
 *  whole: a step reads all of it. sides: what keeps an applicant on one side of a split; without it the whole request does.
 *  makes: the results the rules name. */
export type Reads = { paths: Set<string>; near: Set<string>; whole: boolean; sides: Set<string>; makes: Set<string> };
type Word = { term: string; path: string; aggregate: any };
/** A path without the places in a list: contacts[0].phone and contacts.0.phone are contacts.phone. */
const pathOf = (p: any) => String(p).replace(/\[[^\]]*\]/g, '').replace(/\s*\.\s*/g, '.').replace(/\.\d+(?=\.|$)/g, '').replace(/^\.+|\.+$/g, '').trim();
/** Is one the other, or a part of it? */
const within = (a: string, b: string) => a === b || a.startsWith(`${b}.`);
const LETTERS = '[\\p{L}_$][\\p{L}\\p{M}\\p{N}_$]*';
const CHAIN = `((?:\\s*(?:\\?\\.|\\.)\\s*${LETTERS}|\\s*(?:\\?\\.\\s*)?\\[\\s*(?:\\d+|"[^"\\n]*"|'[^'\\n]*')\\s*\\])*)(\\s*(?:\\?\\.\\s*)?[[(])?`;
const linksOf = (chain: string) => [...chain.matchAll(new RegExp(`\\[\\s*(?:\\d+|"([^"\\n]*)"|'([^'\\n]*)')\\s*\\]|(${LETTERS})`, 'gu'))].map(m => m[1] ?? m[2] ?? m[3] ?? '').filter(Boolean);
/** What a script reads of its input: the paths, and whether it takes the whole (hands it on, goes over its fields). */
function readsOfCode(source: string): { paths: string[]; whole: boolean } {
  // a sentence in quotes is none; quoted text that could be code is looked at, because a quote inside a pattern shifts the pairs
  const code = uncommented(source).replace(/(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g, (m, _q, t, at, all) => (/\[\s*$/.test(all.slice(0, at)) || /[(){}[\];=]|\w[.?]\w/.test(t) ? m : '""')); const paths: string[] = [];
  let whole = /(?<![\w$.])(globalThis|eval|Function|this)\b/.test(code);
  for (const m of code.matchAll(new RegExp(`(?<![\\p{L}\\p{N}_$])(?<!(?<!\\.\\.)\\.)input(?![\\p{L}\\p{N}_$])${CHAIN}`, 'gu'))) {
    const links = linksOf(m[1]), call = m[2]?.trim().endsWith('('), before = code.slice(0, m.index), after = code.slice(m.index! + m[0].length);
    if (call) links.pop();                                                     // a function of the value itself
    const taken = !m[2] && /(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*$/.exec(before);   // const { a, b: c } = input
    if (taken && !taken[1].includes('...') && !taken[1].includes('[')) { for (const x of taken[1].split(',')) { const f = x.split(/[:=]/)[0].trim().replace(/^["']|["']$/g, ''); if (f) paths.push([...links, f].join('.')); } continue; }
    if (links.length) { paths.push(links.join('.')); continue; }
    if (!m[2] && ((/[{,]\s*$/.test(before) && /^\s*:/.test(after)) || /(?:\btypeof\s+|!)$/.test(before))) continue;   // the name of a field, or a question whether there is a request
    whole = true;
  }
  return { paths, whole };
}
/** The names an expression reads that are not under "input": fields stand there by themselves too. */
function namesOfCode(source: string): string[] {
  const code = uncommented(source).replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1/g, (m, _q, at, all) => (/\[\s*$/.test(all.slice(0, at)) ? m : '""'));
  return [...code.matchAll(new RegExp(`(?<![\\p{L}\\p{N}_$.])(${LETTERS})${CHAIN}`, 'gu'))].flatMap(m => { const links = [m[1], ...linksOf(m[2])]; if (m[3]?.trim().endsWith('(')) links.pop(); return links.length && links[0] !== 'input' ? [links.join('.')] : []; });
}
const EXPR_KEYS = new Set(['expression', 'condition', 'when', 'where', 'budget']), PATH_KEYS = new Set(['from', 'list', 'files', 'forEach', 'by', 'key', 'groupBy', 'field', 'term', 'cost', 'data', 'pick']);
/** What the steps of a flow make themselves, unless they name it otherwise. */
const FLOW_MAKES = ['decision', 'calc', 'score', 'model', 'offers', 'found', 'http', 'values', 'table', 'kept', 'sorted', 'cached', 'task', 'parallel', 'envelope', 'release', 'result', 'error', 'items', 'picked', 'allocation', 'route', 'arm', 'Math', 'JSON', 'Date'];
/** What the working copy of the product reads of a request, taken from where its rules name data: conditions, formulas, scripts and the settings
 *  of steps. A label, a note or a message names none. In doubt a field counts as read: hidden, it would change what a case tests. */
export async function readsIn(topicId: string, projectId: string, known: string[]): Promise<Reads> {
  const { draftRuns, graphOf } = await import('./live-use.js'); const { compileExpr } = await import('../services/expr.js'); const { readExpression } = await import('../services/sandbox.service.js'); const { CALC_FUNCS, calcExpr, plainTable } = await import('../services/execute.service.js');
  const { groupsOf, isFormulaArg, whereParts } = await import('../services/table-eval.js'); const { tableWords } = await import('../services/rule-tables.js'); const { makes } = await import('./topic-run.js'); const { fillSettings } = await import('./product-settings.js');
  const r: Reads = { paths: new Set(), near: new Set(), whole: false, sides: new Set(), makes: new Set() }; const vocabulary = new Map<string, Word[]>(); const FUNCS = [...Object.keys(CALC_FUNCS), 'ASSIGN'];
  const wordsOf = async (id: string): Promise<Word[]> => { let v = vocabulary.get(id); if (!v) vocabulary.set(id, v = (await prisma.vocabularyTerm.findMany({ where: { projectId: id, deletedAt: null }, select: { term: true, path: true, aggregate: true } }) as Word[]).sort((x, y) => y.term.length - x.term.length)); return v; };   // the longest first, as the run reads them
  const settings = new Map<string, any[]>(); const settingsOf = async (id: string) => { let v = settings.get(id); if (!v) settings.set(id, v = (await prisma.productSetting.findMany({ where: { projectId: id, deletedAt: null }, select: { name: true } })).map(x => ({ name: x.name, values: { x: 0 } }))); return v; };
  // a script reads what it hands on, so the rules it calls read nothing more; a flow hands on the request as it came
  const { bodies, steps, sure } = await draftRuns(topicId, b => b.type !== 'SCRIPT'); if (!sure) r.whole = true;
  for (const b of bodies) {
    // "<setting> of this product" is a number or a text when it runs
    const d: any = fillSettings(b.content || {}, await settingsOf(b.projectId), 'x'), to = steps.has(b) ? r.paths : r.near, words = await wordsOf(b.projectId), row: any = await (b.kind === 'rule' && b.type === 'DECISION_TABLE' && !d.inputs?.length ? prisma.rule.findUnique({ where: { id: b.id }, select: { inputSchema: true, outputSchema: true } }) : null);
    const seen = new Set<string>(); const read = (p: any): void => {
      const s = String(p ?? '').trim(); if (!s.startsWith('@')) { if (pathOf(s)) to.add(pathOf(s)); return; }
      const a = !seen.has(s) && words.find(w => w.path === s)?.aggregate; seen.add(s); if (!a?.list) return;   // a counted word: the fields it looks at in the list
      for (const w of [a.where].flat()) if (w?.field) { read(inList(a.list, w.field)); cell(w.cell); } if (a.field) read(inList(a.list, a.field)); };
    const inList = (list: any, f: any) => (String(f).startsWith('@') || within(pathOf(f), pathOf(list)) ? String(f) : `${list}.${f}`);
    const wordIn = (p: string, how = '') => new RegExp(`(?<![\\p{L}\\p{N}_.])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, `${how}u`);
    /** A formula: the words in it, also by the name people see. sentence: a result may be plain text, which names nothing. */
    const formula = (text: any, sentence = false) => {
      const plain = String(text ?? ''); if (!plain.trim()) return; let named = plain;
      for (const w of words) if (w.term && w.term !== w.path && named.toLowerCase().includes(w.term.toLowerCase())) named = named.replace(wordIn(w.term, 'gi'), `\u0003${w.path}\u0003`);
      for (const t of new Set([plain, named.replace(/\u0003/g, '')])) {
        const counted: string[] = []; const e = calcExpr(t).replace(/@[A-Za-z_]\w*/g, m => { counted.push(m); return '0'; }).replace(/\b[A-Za-z_]\w* of ([A-Za-z_][\w.]*)/g, '$1');
        try {
          let code = compileExpr(e, [...words.map(w => w.path), ...known], FUNCS); readExpression(code); counted.forEach(read);
          for (const m of code.matchAll(/\bASSIGN\(\s*"(?:[^"\\]|\\.)*"\s*,\s*(?:__get\("([^"]*)"\)\s*,)?/g)) if (m[1]) r.sides.add(m[1]); else r.whole = true;   // no single field keeps the side
          // SUM(list, "field") looks at that field of the items only
          code = code.replace(/\b(?:SUM|AVG|AVERAGE|MIN|MINIMUM|LOWEST|MAX|MAXIMUM|HIGHEST|COUNT)\(\s*__get\("([^"]*)"\)\s*,\s*"([^"]*)"\s*\)/g, (_m, p, f) => { read(`${p}.${f}`); return '0'; });
          for (const m of code.matchAll(/__get\(("(?:[^"\\]|\\.)*")\)/g)) read(JSON.parse(m[1]));
        } catch { if (!sentence) for (const p of [...words.map(w => w.path), ...known]) if (wordIn(p).test(t)) read(p); }
      }
    };
    const cell = (c: any) => { const m = typeof c === 'string' && /^\s*(>=|<=|!=|>|<|=)\s*(.*)$/s.exec(c); if (m && isFormulaArg(m[2], m[1])) formula(m[2]); };
    const condition = (name: string, c: any) => {
      const q = /^(any|all|count):(.*)$/.exec(name); if (!q) { read(name); cell(c); return; }
      const where = /^\s*WHERE\b/i.test(String(c ?? '')) ? whereParts(String(c)).conds : [];
      for (const list of q[2].split('+').map(x => x.trim())) {
        if (!where.length && q[1] !== 'count') read(list); else read(`${list}.*`);                      // a text that lists its items is read, a list of objects by the fields named
        for (const w of where) for (const f of [w.field, w.field.split('.').pop()!, w.field.replace(/^.*\[\]\./, '')]) read(inList(list, f)); }
      for (const w of where) cell(w.cell); if (!where.length) cell(c); };
    const code = (source: any) => { const x = readsOfCode(String(source ?? '')); if (x.whole) r.whole = true; x.paths.forEach(read); };
    const graph = graphOf(b);
    if (graph) {
      const nodes: any[] = (graph.nodes || []).map((n: any) => ({ ...(n?.data || {}), kind: String(n?.type || n?.data?.kind || '').toLowerCase() })); const made = new Set([...FLOW_MAKES, ...nodes.flatMap(n => [n.outputAs, n.target, n.writeTo, n.ruleSlug || n.rule].filter(Boolean).map(x => String(x).split('.')[0].replace(/-/g, '_')))]);
      for (const x of nodes.flatMap(n => [n.outputAs, n.target, ...(n.fields || []).map((f: any) => f?.name), ...(n.items || []).map((f: any) => f?.name), ...(n.rows || []).flatMap((q: any) => (q?.set || []).map((f: any) => f?.name)), ...Object.keys((typeof n.return === 'object' && n.return) || {})])) if (x) r.makes.add(String(x));
      // the request is "input" there, or its body when an API passed it on
      const step = (p: any) => { const s = pathOf(p); if (!s) return; if (!within(s, 'input')) { if (!s.includes('.') || !made.has(s.split('.')[0])) r.near.add(s); return; }
        const f = s.slice(6); if (!f || f === 'body') { r.whole = true; return; } to.add(f); if (/^(body|params|query)\./.test(f)) to.add(f.replace(/^\w+\./, '')); };
      const expression = (s: string) => { const x = readsOfCode(s); if (x.whole) r.whole = true; for (const p of [...x.paths.map(y => `input.${y}`), ...namesOfCode(s)]) step(p); };
      const setting = (v: any, key: string, kind: string): void => {
        if (Array.isArray(v)) return v.forEach(x => setting(x, key, kind)); if (isPlain(v)) return Object.entries(v).forEach(([k, x]) => setting(x, k, kind)); if (typeof v !== 'string') return;
        for (const m of v.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) step(m[1]); const one = /^\$([A-Za-z_]\w*(?:\.\w+)*)$/.exec(v); if (one) step(one[1]);
        if (EXPR_KEYS.has(key)) expression(v); else if (PATH_KEYS.has(key) || (key === 'value' && kind === 'switch')) step(v); };
      for (const { kind, ...n } of nodes) {
        const { label: _l, description: _d, note: _n, ...set } = n; setting(set, '', kind);
        if ((kind === 'nextbestoffer' && !n.from) || (kind === 'split' && !n.key) || kind === 'validate') r.whole = true;
        if (['foreach', 'filterlist', 'sortlist'].includes(kind) && !n.list && !n.from) step('input.body.items'); if (kind === 'items' && !n.from && !n.dataset) step('input.items'); if (kind === 'filecheck' && !n.files) step('input.files');
        if (kind === 'model') { if (n.fields?.length) { for (const f of n.fields) if (f?.name && !f.from) step(`input.body.${f.name}`); } else { const fs = await modelReads(b.projectId, String(n.model || '')); if (fs) fs.forEach(f => to.add(pathOf(f))); else r.whole = true; } }
      }
      continue;
    }
    for (const m of makes({ definition: d })) r.makes.add(m);
    switch (b.type) {
      case 'DECISION_TABLE': {
        const t = plainTable({ definition: d, inputSchema: row?.inputSchema, outputSchema: row?.outputSchema }); for (const o of t.outputs) r.makes.add(String(o?.name || ''));
        for (const c of t.inputs) if (!/^(any|all|count):/.test(String(c?.name || ''))) read(c?.name);
        for (const l of t.rules || []) { for (const g of groupsOf(t, l)) for (const c of g.cells) condition(String(c.name), c.cell); for (const o of Array.isArray(l?.outputs) ? l.outputs : []) if (typeof o === 'string' && !/^\s*("[^"]*"|'[^']*')\s*$/.test(o)) formula(o, true); }
        break;
      }
      case 'DECISION_TREE': {
        if (!d.root) { r.whole = true; break; }
        const todo: any[] = [d.root];   // as deep as it runs
        while (todo.length) { const n = todo.pop(); if (!n) continue; for (const c of [n.conditions, ...(n.orGroups || [])].flat()) if (c?.field) read(c.field); for (const k of Object.keys(n.outputs || {})) r.makes.add(k); todo.push(n.then, n.else); }
        break;
      }
      case 'SCORECARD': for (const a of d.attributes || []) read(a?.name); for (const k of ['score', 'decision']) r.makes.add(k); break;
      case 'LOOKUP': read(d.primaryKey); for (const x of (d.rows || []).slice(0, 1)) for (const k of Object.keys(x || {})) r.makes.add(k); break;
      case 'FORMULA':
        if (!Array.isArray(d.lines)) { const x = String(d.source ?? d.expression ?? ''); code(x); namesOfCode(x).forEach(read); break; }
        for (const l of d.lines) { if (l?.table) { tableWords(l.table).forEach(read); if (l.table.kind === 'split' && l.table.key) r.sides.add(l.table.key); } else formula(l?.expr); }
        break;
      case 'SCRIPT':
        code(d.source);                                                        // its results: the fields of the objects it writes, and what it sets
        for (const m of uncommented(String(d.source ?? '')).matchAll(new RegExp(`[{,]\\s*(?:"([^"\\n]*)"|'([^'\\n]*)'|(${LETTERS}))\\s*(?=[:,}])|(?:\\.\\s*(${LETTERS})|\\[\\s*(?:"([^"\\n]*)"|'([^'\\n]*)')\\s*\\])\\s*=(?!=)`, 'gu'))) r.makes.add(m.slice(1).find(x => x !== undefined)!);
        break;
      case 'MODEL_CALL': {
        const fs = d.fields?.length ? d.fields : await modelReads(b.projectId, String(d.model || ''), d.version); if (!fs) { r.whole = true; break; }
        for (const f of fs) read(d.forEach ? `${d.forEach}.${f}` : f); break;
      }
      default: r.whole = true;                                                 // an AI step, an offer: they get the request as it is
    }
  }
  return r;
}
/** The fields a model takes, found as the prediction finds the model; null = nobody wrote them down. */
async function modelReads(projectId: string, ref: string, version?: any): Promise<string[] | null> {
  const OR = [{ id: ref }, { slug: ref }]; const m = await prisma.model.findFirst({ where: { projectId, OR } }) ?? await prisma.model.findFirst({ where: { OR, project: { workspace: { projects: { some: { id: projectId } } } } } }); if (!m) return null;
  const v = await prisma.modelVersion.findFirst({ where: { modelId: m.id, ...(version ? { version: Number(version) } : { status: 'PUBLISHED' }) }, select: { config: true, report: true } }); const c: any = v?.config || {};
  const inputs = [...((v?.report as any)?.inputs || []).map((i: any) => i?.name), ...(c.features || [])].filter(Boolean).map(String); if (!inputs.length) return null;
  return [...inputs, ...Object.values((m.config as any)?.inputMap || {}).filter(Boolean).map(String)];
}
/** Does the product read the value at this path? near: any part of the path may be where a step started. */
function isRead(r: Reads, at: string): boolean {
  const q = pathOf(at), mine = q.split('.'); const reads = (p: string) => within(q, p) || within(p, q);
  if ([...r.paths].some(reads)) return true;
  return [...r.near].some(p => { const all = p.split('.'); return [all, all.slice(1)].some(ls => ls.length > 0 && mine.some((_, i) => { const rest = mine.slice(i); return ls.every((l, k) => k >= rest.length || l === rest[k]); })); });
}
const HIDDEN = '••••';
/** A request without the personal data that no rule reads, and which personal fields stay. Lists and objects keep their shape. at: the name of a value that is not a whole request. */
export function hide(input: any, r: Reads, kept: Set<string>, at = ''): any {
  const blank = (v: any) => v === null || v === undefined || v === ''; const all = r.whole || [...r.sides].some(k => blank(getPath(input, k)) && blank(input?.[k]));
  const go = (v: any, at: string, personal: boolean): any => {
    if (Array.isArray(v)) return v.map(x => go(x, at, personal)); if (isPlain(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, go(x, at ? `${at}.${k}` : k, personal || isPersonalKey(k, x))]));
    if (!personal || blank(v)) return v; if (all || isRead(r, at)) { kept.add(at); return v; } return HIDDEN; };
  return go(input, at, at.split('.').some(k => isPersonalKey(k, input)));
}
/** Requests as test cases of the product: the answer that was found right is what is expected, in the words of the product. A case stays when
 *  the request goes, and everybody who can open the project sees it: it is named by its day, never by the key, which may be the applicant's name or number; personal data that no rule reads is hidden, and the answer names the personal fields that stay, in the request or in what is expected (kept). */
export async function toCases(topicId: string, body: { ids: string[] }, user: AuthUser) {
  const t = await topicOf(topicId); const r = await runOf(t.id); if (!(await inputsSeen(user, t.id))) throw new AppError('FORBIDDEN', 'You may not see the data of these requests', 403);
  const xs = await prisma.shadowAnswer.findMany({ where: { topicId: t.id, id: { in: (body.ids || []).slice(0, 200).map(String) } } }); if (!xs.length) throw new ValidationError('Choose the requests');
  const reads = await readsIn(t.id, t.projectId, [...new Set(xs.flatMap(x => pathsOf(x.input)))]); const kept = new Set<string>();
  // a case is run on any later day: it carries the day of the decision, unless the request or the product names one
  const { decisionDateIn } = await import('../services/table-eval.js'); const zone = await zoneOf(t.projectId); const own = (await prisma.topic.findUnique({ where: { id: t.id }, select: { settings: true } }))?.settings as any; const fixed = own?.decisionDate || own?.decisionDateField;
  if (own?.decisionDateField) reads.paths.add(pathOf(own.decisionDateField));   // no rule may read it, the product does: hidden, there is no day to decide for
  const inputOf = (x: typeof xs[number]) => ({ ...hide(x.input, reads, kept), ...(!fixed && !decisionDateIn(x.input) && { _decisionDate: dayOf(x.at, zone).toISOString().slice(0, 10) }) });
  // where both gave the same, or a person said so, our own answer is what is expected; else the old one in our words
  const expected = (x: typeof xs[number]) => Object.fromEntries(Object.entries(leaves(x.theirs)).flatMap(([field, old]) => {
    const p = pairsOf(r).find(y => y.theirs === field); const [name, ours] = find(x.ours ?? {}, p?.ours || field); if (r.ignore.includes(field)) return [];
    const differs = (x.diffs as Diff[]).some(d => d.field === field); const v = !x.error && (!differs || x.verdict === 'ours' || x.verdict === 'agreed') ? ours : p?.values?.[String(old)] ?? old;
    if (v === null || v === undefined || v === '') return [];
    // personal data, in a list as well: a result of ours stays and is named, what is only of the applicant goes
    const personal = new Set<string>(); hide(v, { ...reads, whole: true }, personal, name); if (personal.size && ours === undefined && !reads.makes.has(name) && !reads.makes.has(name.split('.')[0])) return [];
    personal.forEach(p => kept.add(p)); return [[name, v]];
  }));
  const made = await (await import('./topic-run.js')).importCases({ topicId: t.id, rows: xs.map(x => ({ name: `Old system ${x.at.toISOString().slice(0, 16).replace('T', ' ')} ${x.id.slice(-6)}`, input: inputOf(x), expected: expected(x) })) }, user);
  return { ...made, kept: [...kept].sort() };
}
/** The differences as a workbook, without the data of the requests, and the requests the old system answers in another way since the baseline. */
export async function workbook(topicId: string, q: { days?: any }, user: AuthUser): Promise<Buffer> {
  const t = await topicOf(topicId); await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user); const { areaOf, assertCapable } = await import('../services/access.service.js'); await assertCapable(user, 'export_data', { ...(await areaOf('topic', t.id)), resourceType: 'topic', resourceId: t.id });
  const ExcelJS = (await import('exceljs')).default; const wb = new ExcelJS.Workbook(); await differencesSheet(wb, t.id, since(q.days));
  const run = await prisma.shadowRun.findUnique({ where: { topicId: t.id } });
  if (run?.baselineAt) {
    const list = await prisma.shadowAnswer.findMany({ where: { topicId: t.id, moved: true, at: { gte: since(q.days) } }, orderBy: { at: 'desc' }, take: 50_000, select: { key: true, at: true, theirs: true, ours: true, baseline: true } }); const pairs = pairsOf(run);
    sheet(wb, 'Old answer changed', ['Request', 'Decided at', 'Result', 'At the baseline', 'Now', 'XRules'], list.flatMap(x => movedFields(x.baseline, x.theirs, run.ignore).map(c => [x.key, x.at, c.field, c.was, c.now, find(x.ours ?? {}, pairs.find(p => p.theirs === c.field)?.ours || c.field)[1]])));
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const SAID: Record<string, string> = { ours: 'XRules', theirs: 'Old system', agreed: 'Accepted' };
/** The sheet of the differences, for this workbook and for the conversion report (migrate/report.ts). */
export async function differencesSheet(wb: any, topicId: string, from = new Date(0), name = 'Differences') {
  const list = await prisma.shadowAnswer.findMany({ where: { topicId, same: false, at: { gte: from } }, orderBy: { at: 'desc' }, take: 50_000, select: { key: true, at: true, diffs: true, error: true, verdict: true, note: true, verdictBy: true } });
  sheet(wb, name, ['Request', 'Decided at', 'Result', 'Old system', 'XRules', 'Who is right', 'Note', 'Said by'],
    list.flatMap(x => (x.error ? [{ field: 'No decision', theirs: '', ours: x.error }] : (x.diffs as any[])).map(d => [x.key, x.at, d.field, d.theirs, d.ours, SAID[x.verdict || ''], x.note, x.verdictBy])));
}
