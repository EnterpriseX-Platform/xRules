// Dashboards people build and share, one module for every screen that shows numbers (ported from Case-Management's
// dashboards: the same Dash / Widget / Measure / Rule model, chart · figures · pivot · table · text widgets, where-rules,
// group-by and split-by, compare, variables, annotations and a scheduled report; folders are not kept, tags are).
// The numbers are worked out here, on the server, from xRules sources — rows never go to the browser except the few a
// table or the decision stream shows:
//   simulation  each row of a simulation run (inputs, and per version outcome, reason, approved and answer words)
//   decisions   live decisions (executions) · rollups  Monitor's hourly rollups · outcomes  good or bad after a decision
//   tests       test runs · changes  releases, approvals and other audited changes
// A result is a table: the first column is the group, then one column per measure (or per split value).
import { prisma } from '../config/database.js';
import { LIVE_SQL } from './decision-record.js';
import { assertProjectAccess } from '../services/_access.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertViewItem, mayViewIds, runEyes, SEEN_RUN } from '../services/view.js';
import type { AuthUser } from '../middleware/auth.js';
import * as SR from './sim-results.js';

export type Rule = { field: string; op: string; value?: any };
export type Measure = { label: string; agg: string; field?: string; where?: Rule[] };
export type Pos = { x: number; y: number; w: number; h: number };
export type Widget = { id?: string; type: string; title: string; measures?: Measure[]; groupBy?: string; splitBy?: string; where?: Rule[]; chart?: string; limit?: number;
  text?: string; compare?: boolean; bins?: number; pos?: Pos; minVersions?: number; maxVersions?: number; vs?: number };
export type DashVar = { name: string; label?: string; type: string; field?: string; options?: string[]; multi?: boolean; includeAll?: boolean; default?: string[] };
export type Annotation = { name: string; action: string; hidden?: boolean };
export type Report = { enabled: boolean; every: 'daily' | 'weekly' | 'monthly'; at?: string; weekday?: number; day?: number; lastSent?: string; to?: 'team' | 'me' };
export type Source = { kind: 'simulation' | 'decisions' | 'rollups' | 'outcomes' | 'tests' | 'changes'; runId?: string; compareRunId?: string; topicId?: string };
export type Spec = { widgets: Widget[]; where?: Rule[]; from?: string; to?: string; refresh?: number; variables?: DashVar[]; annotations?: Annotation[]; report?: Report; calc?: SR.Calc[] };
export type Filter = { from?: string; to?: string; where?: Rule[]; vars?: Record<string, string[]>; calc?: SR.Calc[] };
export type Result = { columns: string[]; rows: (string | number | null)[][]; note?: string; hidden?: boolean };

const who = (u: AuthUser) => u.email || u.userId;
const OPS = ['eq', 'ne', 'in', 'notin', 'gt', 'gte', 'lt', 'lte', 'between', 'contains', 'filled', 'empty'];
const AGGS = ['count', 'sum', 'avg', 'median', 'p90', 'p95', 'min', 'max', 'rate', 'ratio'];

// ------------------------------------------------------------------------------------------- time ranges
/** "now-7d", "now-24h", "now" or an ISO time */
export function resolveRel(s: string | undefined, fallback: string): Date {
  const v = s || fallback; const m = /^now(?:-(\d+)([mhdwM]))?$/.exec(v);
  if (!m) { const d = new Date(v); return isNaN(+d) ? new Date() : d; }
  if (!m[1]) return new Date();
  const n = Number(m[1]); const ms = { m: 60e3, h: 36e5, d: 864e5, w: 7 * 864e5, M: 30 * 864e5 }[m[2] as 'm'];
  return new Date(Date.now() - n * ms);
}

// ------------------------------------------------------------------------------------------- SQL sources
type F = { sql: string; type: 'text' | 'num' | 'time' | 'bool'; label: string };
/** items: what the reader may not view is left out. $4 = the ids hidden from them; for runs $5 = the products they may view (runEyes, services/view.ts). */
type SqlSource = { base: string; time: string; fields: Record<string, F>; stream?: string[]; items?: 'runs' | 'products' };
const outcomeSql = (o: string) => `COALESCE(${o}->>'outcome', ${o}->>'decision', ${o}->>'Final decision', ${o}->>'result')`;
/** the body of an API answer; there a decision can also be an object, which is no outcome */
const bodyWord = (w: string) => `CASE WHEN jsonb_typeof(e.output->'body'->'${w}') = 'string' THEN e.output->'body'->>'${w}' END`;
/** the priced outside calls of a run, as they were kept with it (lineage.calls); nothing for a run that has none */
const callNum = (w: string) => `CASE WHEN jsonb_typeof(e.lineage->'calls'->'${w}') = 'number' THEN (e.lineage->'calls'->>'${w}')::float8 END`;
const SOURCES: Record<string, SqlSource> = {
  decisions: {
    base: `SELECT e.id, e."createdAt" AS at, COALESCE(t.product, t.name, '(none)') AS product, COALESCE(t.name, '(none)') AS topic, COALESCE(r.slug, f.slug, '(none)') AS rule,
      COALESCE(e.environment, 'default') AS environment, e.status::text AS status, (e.status::text = 'FAILED') AS error, e.duration AS ms,
      COALESCE(${outcomeSql('e.output')}, ${['outcome', 'decision', 'Final decision', 'result'].map(bodyWord).join(', ')}, CASE WHEN e.status::text = 'FAILED' THEN 'Error' ELSE '(none)' END) AS outcome,
      COALESCE(e.output->>'reason', ${bodyWord('reason')}, '(none)') AS reason,
      ${callNum('made')} AS calls_made, ${callNum('avoided')} AS calls_avoided, ${callNum('cost')} AS call_cost, ${callNum('saved')} AS money_saved, e.lineage->'calls'->>'currency' AS call_currency,
      COALESCE(e.lineage->>'arm', CASE WHEN e."targetType" = 'challenger' THEN 'challenger' ELSE 'champion' END) AS arm
      FROM executions e LEFT JOIN rules r ON r.id = e."ruleId" LEFT JOIN flows f ON f.id = e."flowId"
      LEFT JOIN topics t ON t.id = COALESCE(r."topicId", f."topicId", e.lineage->>'topicId')
      WHERE COALESCE(r."projectId", f."projectId", e."projectId", t."projectId") = $1 AND e."createdAt" >= $2 AND e."createdAt" < $3 AND ${LIVE_SQL}
        AND ${SEEN_RUN('COALESCE(e."ruleId", e."flowId")', `COALESCE(e.lineage->>'topicId', f."topicId")`, '$4', '$5')}`,
    time: 'at', items: 'runs',
    fields: { product: { sql: 'product', type: 'text', label: 'Product' }, topic: { sql: 'topic', type: 'text', label: 'Product name' }, rule: { sql: 'rule', type: 'text', label: 'Rule or flow' },
      outcome: { sql: 'outcome', type: 'text', label: 'Outcome' }, reason: { sql: 'reason', type: 'text', label: 'Reason' }, environment: { sql: 'environment', type: 'text', label: 'Environment' },
      arm: { sql: 'arm', type: 'text', label: 'Arm' }, status: { sql: 'status', type: 'text', label: 'Status' }, error: { sql: 'error', type: 'bool', label: 'Error' }, ms: { sql: 'ms', type: 'num', label: 'Time taken (ms)' },
      calls_made: { sql: 'calls_made', type: 'num', label: 'Calls made' }, calls_avoided: { sql: 'calls_avoided', type: 'num', label: 'Calls avoided' }, call_cost: { sql: 'call_cost', type: 'num', label: 'Call cost' },
      money_saved: { sql: 'money_saved', type: 'num', label: 'Money saved' }, call_currency: { sql: 'call_currency', type: 'text', label: 'Call currency' } },
    stream: ['at', 'product', 'outcome', 'reason', 'ms', 'id'],
  },
  rollups: {
    base: `SELECT d.hour AS at, COALESCE(t.product, t.name) AS product, t.name AS topic, d.n, d.errors, d.approved, d."limitSum" AS limitsum, d."limitN" AS limitn
      FROM decision_rollups d JOIN topics t ON t.id = d."topicId" WHERE d."projectId" = $1 AND d.hour >= $2 AND d.hour < $3 AND NOT (d."topicId" = ANY($4::text[]))`,
    time: 'at', items: 'products',
    fields: { product: { sql: 'product', type: 'text', label: 'Product' }, topic: { sql: 'topic', type: 'text', label: 'Product name' }, n: { sql: 'n', type: 'num', label: 'Decisions' },
      errors: { sql: 'errors', type: 'num', label: 'Errors' }, approved: { sql: 'approved', type: 'num', label: 'Approved' }, limitsum: { sql: 'limitsum', type: 'num', label: 'Limit total' }, limitn: { sql: 'limitn', type: 'num', label: 'Limits counted' } },
  },
  outcomes: {
    base: `SELECT o."decidedAt" AS at, o."outcomeDate" AS known, COALESCE(t.product, t.name) AS product, t.name AS topic, o.outcome, o.bad, COALESCE(o."scoreBin", '(none)') AS scorebin
      FROM decision_outcomes o JOIN topics t ON t.id = o."topicId" WHERE o."projectId" = $1 AND o."decidedAt" >= $2 AND o."decidedAt" < $3 AND NOT (o."topicId" = ANY($4::text[]))`,
    time: 'at', items: 'products',
    fields: { product: { sql: 'product', type: 'text', label: 'Product' }, topic: { sql: 'topic', type: 'text', label: 'Product name' }, outcome: { sql: 'outcome', type: 'text', label: 'Outcome' },
      bad: { sql: 'bad', type: 'bool', label: 'Bad' }, scorebin: { sql: 'scorebin', type: 'text', label: 'Score band' } },
  },
  tests: {
    base: `SELECT r."createdAt" AS at, s.name AS suite, r.status::text AS status, r.passed, r.failed, r.errored, r."totalRows" AS total
      FROM test_runs r JOIN test_suites s ON s.id = r."testSuiteId" WHERE s."projectId" = $1 AND r."createdAt" >= $2 AND r."createdAt" < $3`,
    time: 'at',
    fields: { suite: { sql: 'suite', type: 'text', label: 'Test suite' }, status: { sql: 'status', type: 'text', label: 'Status' }, passed: { sql: 'passed', type: 'num', label: 'Passed' },
      failed: { sql: 'failed', type: 'num', label: 'Failed' }, errored: { sql: 'errored', type: 'num', label: 'Errors' }, total: { sql: 'total', type: 'num', label: 'Cases' } },
  },
  changes: {
    base: `SELECT a."createdAt" AS at, a.action, a.resource, split_part(a.action, '.', 1) AS area, COALESCE(u.email, a."userId") AS person
      FROM audit_logs a LEFT JOIN users u ON u.id = a."userId" JOIN projects p ON p."workspaceId" = a."workspaceId" WHERE p.id = $1 AND a."createdAt" >= $2 AND a."createdAt" < $3
      UNION ALL
      SELECT v."createdAt", 'review.' || lower(v.status), v."targetType", 'approval', v."submittedBy" FROM review_requests v WHERE v."projectId" = $1 AND v."createdAt" >= $2 AND v."createdAt" < $3`,
    time: 'at',
    fields: { action: { sql: 'action', type: 'text', label: 'Action' }, resource: { sql: 'resource', type: 'text', label: 'What' }, area: { sql: 'area', type: 'text', label: 'Area' }, person: { sql: 'person', type: 'text', label: 'Person' } },
  },
};
const TIMES = ['hour', 'day', 'week', 'month'];
function fieldSql(src: SqlSource, f: string): F {
  const m = f.match(/^time\.(hour|day|week|month)$/);
  if (m) return { sql: m[1] === 'week' ? `to_char(date_trunc('week', x.${src.time}), 'IYYY-"W"IW')` : `to_char(date_trunc('${m[1]}', x.${src.time}), '${m[1] === 'hour' ? 'YYYY-MM-DD HH24:00' : m[1] === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM'}')`, type: 'time', label: f };
  const x = src.fields[f]; if (!x) throw new ValidationError(`No field ${f} here`);
  return { ...x, sql: `x.${x.sql}` };
}
function ruleSql(src: SqlSource, r: Rule, p: any[]): string {
  if (!OPS.includes(r.op)) throw new ValidationError(`Unknown condition ${r.op}`);
  const f = fieldSql(src, r.field); const v = r.value; const vals = Array.isArray(v) ? v : String(v ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const ph = (x: any) => { p.push(x); return `$${p.length}`; };
  const bv = (s: string) => (/^(yes|true|1)$/i.test(s) ? 'true' : /^(no|false|0)$/i.test(s) ? 'false' : s);
  switch (r.op) {
    case 'eq': case 'in': return `(${f.sql})::text = ANY(${ph(f.type === 'bool' ? vals.map(bv) : vals.map(String))}::text[])`;
    case 'ne': case 'notin': return `NOT ((${f.sql})::text = ANY(${ph(f.type === 'bool' ? vals.map(bv) : vals.map(String))}::text[]))`;
    case 'gt': return `${f.sql} > ${ph(Number(vals[0]))}`; case 'gte': return `${f.sql} >= ${ph(Number(vals[0]))}`;
    case 'lt': return `${f.sql} < ${ph(Number(vals[0]))}`; case 'lte': return `${f.sql} <= ${ph(Number(vals[0]))}`;
    case 'between': return `${f.sql} >= ${ph(Number(vals[0]))} AND ${f.sql} < ${ph(Number(vals[1]))}`;
    case 'contains': return `(${f.sql})::text ILIKE ${ph(`%${vals[0] ?? ''}%`)}`;
    case 'filled': return `${f.sql} IS NOT NULL`; case 'empty': return `${f.sql} IS NULL`;
  }
  return 'true';
}
function aggSql(src: SqlSource, m: Measure, p: any[]): string {
  const agg = String(m.agg || 'count'); if (!AGGS.includes(agg)) throw new ValidationError(`Unknown measure ${agg}`);
  const cond = (m.where || []).filter(r => r.field).map(r => ruleSql(src, r, p)).join(' AND ');
  const flt = cond ? ` FILTER (WHERE ${cond})` : '';
  if (agg === 'count') return `count(*)${flt}`;
  if (agg === 'rate') { const f = m.field ? fieldSql(src, m.field) : null; const hit = f ? (f.type === 'bool' ? `(${f.sql})` : `(${f.sql}) IS NOT NULL`) : 'true'; return `avg(CASE WHEN ${hit}${cond ? ` AND ${cond}` : ''} THEN 1.0 ELSE 0 END)`; }
  if (agg === 'ratio') { const [a, b] = String(m.field || '').split('/'); return `sum(${fieldSql(src, a).sql})${flt} / NULLIF(sum(${fieldSql(src, b).sql})${flt}, 0)`; }
  const f = fieldSql(src, m.field || ''); if (f.type !== 'num') throw new ValidationError(`${m.label}: ${f.label} is not a number`);
  if (agg === 'median' || agg === 'p90' || agg === 'p95') return `percentile_cont(${agg === 'median' ? 0.5 : agg === 'p90' ? 0.9 : 0.95}) WITHIN GROUP (ORDER BY ${f.sql})${flt}`;
  return `${agg}(${f.sql})${flt}`;
}
async function sqlQuery(kind: string, projectId: string, w: Widget, flt: Filter, user: AuthUser): Promise<Result> {
  const src = SOURCES[kind];
  const from = resolveRel(flt.from, 'now-30d'), to = resolveRel(flt.to, 'now');
  const see = src.items && await runEyes([projectId], user);
  const p: any[] = [projectId, from, to, ...(see ? [see.hidden, ...(src.items === 'runs' ? [see.products] : [])] : [])];
  const rules = [...(flt.where || []), ...(w.where || [])].filter(r => r.field);
  const where = rules.length ? `WHERE ${rules.map(r => ruleSql(src, r, p)).join(' AND ')}` : '';
  if (w.type === 'stream' || w.type === 'table' && !w.groupBy && !(w.measures || []).length) {
    const cols = src.stream || Object.keys(src.fields).slice(0, 6);
    const lim = Math.max(1, Math.min(Number(w.limit || 50), 200));
    const rows: any[] = await prisma.$queryRawUnsafe(`WITH x AS (${src.base}) SELECT ${src.stream ? 'x.at, ' : `x.${src.time} AS at, `}${cols.filter(c => c !== 'at').map(c => `x.${c}`).join(', ')} FROM x ${where} ORDER BY x.${src.time} DESC LIMIT ${lim}`, ...p);
    const names = ['at', ...cols.filter(c => c !== 'at')];
    return { columns: names.map(c => (c === 'at' ? 'When' : src.fields[c]?.label || (c === 'id' ? '_id' : c))), rows: rows.map(r => names.map(c => (r[c] instanceof Date ? r[c].toISOString() : r[c] ?? null))) };
  }
  const ms = (w.measures?.length ? w.measures : [{ label: 'Rows', agg: 'count' }]);
  if (w.type === 'figures') {
    const one = async (a: Date, b: Date) => { const q = [projectId, a, b, ...p.slice(3)]; const sel = ms.map((m, i) => `${aggSql(src, m, q)} AS m${i}`).join(', '); const r: any[] = await prisma.$queryRawUnsafe(`WITH x AS (${src.base}) SELECT ${sel} FROM x ${where}`, ...q); return ms.map((_, i) => num(r[0]?.[`m${i}`])); };
    const cur = await one(from, to);
    if (w.compare) { const span = +to - +from; const prev = await one(new Date(+from - span), from); return { columns: ['Figure', 'Value', 'Previous period'], rows: ms.map((m, i) => [m.label, cur[i], prev[i]]) }; }
    return { columns: ['Figure', 'Value'], rows: ms.map((m, i) => [m.label, cur[i]]) };
  }
  const g = w.groupBy ? fieldSql(src, w.groupBy) : null; const s = w.splitBy ? fieldSql(src, w.splitBy) : null;
  const sel = ms.map((m, i) => `${aggSql(src, m, p)} AS m${i}`).join(', ');
  const groups = [g && `${g.sql} AS g`, s && `${s.sql} AS s`].filter(Boolean).join(', ');
  const by = [g && 'g', s && 's'].filter(Boolean).join(', ');
  const timeline = g?.type === 'time';
  const lim = Math.max(1, Math.min(Number(w.limit || 50), 500));
  const rows: any[] = await prisma.$queryRawUnsafe(`WITH x AS (${src.base}) SELECT ${groups ? `${groups}, ` : ''}${sel}, count(*) AS __n FROM x ${where} ${by ? `GROUP BY ${by}` : ''} ${by ? (timeline ? 'ORDER BY g' : 'ORDER BY __n DESC') : ''} ${by ? `LIMIT ${s ? lim * 20 : lim}` : ''}`, ...p);
  return shape(w, ms, rows.map(r => ({ g: r.g === null || r.g === undefined ? '—' : String(r.g), s: r.s === null || r.s === undefined ? '—' : String(r.s), v: ms.map((_, i) => num(r[`m${i}`])) })), !!g, !!s);
}
const num = (v: any) => (v === null || v === undefined ? null : typeof v === 'bigint' ? Number(v) : typeof v === 'object' && 'toNumber' in v ? v.toNumber() : Number(v));
/** rows of (group, split, values) → Case-Management's table: group, then one column per measure or per split value */
function shape(w: Widget, ms: Measure[], rows: { g: string; s: string; v: (number | null)[] }[], hasG: boolean, hasS: boolean): Result {
  if (!hasG && !hasS) return { columns: ['', ...ms.map(m => m.label)], rows: [['All', ...(rows[0]?.v || ms.map(() => null))]] };
  if (hasS) {
    const sv = Array.from(new Set(rows.map(r => r.s))).sort();
    const keys: string[] = []; const at = new Map<string, (number | null)[]>();
    for (const r of rows) { if (!at.has(r.g)) { at.set(r.g, sv.map(() => null)); keys.push(r.g); } at.get(r.g)![sv.indexOf(r.s)] = r.v[0]; }
    return { columns: [w.groupBy || '', ...sv], rows: keys.map(k => [k, ...at.get(k)!]) };
  }
  return { columns: [w.groupBy || '', ...ms.map(m => m.label)], rows: rows.map(r => [r.g, ...r.v]) };
}

// ------------------------------------------------------------------------------------------- simulation source
async function runOf(id: string, projectId: string, user: AuthUser) {
  const r = await prisma.bulkRun.findUnique({ where: { id } }); if (!r || r.targetType !== 'simulation' || r.projectId !== projectId) throw new NotFoundError('Simulation run');
  if (r.createdBy !== who(user)) await assertViewItem('topic', r.targetId, user);   // as the run itself (platform/simulation.ts)
  return r;
}
const labelsOf = (run: any): string[] => { const s = (run.source as any)?.sim || {}; return (s.versions || [s.a, s.b].filter(Boolean)).map((v: any) => v?.label || 'Version'); };
/** words a template uses, from the run: its limit and risk words, its first break-down and a score */
function tokensOf(run: any, cols: string[]) {
  const sim = (run.source as any)?.sim || {};
  const ins = cols.filter(c => c.startsWith('in.'));
  const seg = (sim.segments || []).map((s: any) => `in.${s.field}`).find((c: string) => cols.includes(c)) || ins.find(c => !/amount|income|salary|debt|limit|score|date|recorded/i.test(c)) || 'v1.outcome';
  const score = ins.find(c => /score/i.test(c)) || ins.find(c => /income|salary/i.test(c)) || seg;
  const risk = sim.riskField ? (cols.includes(`in.${sim.riskField}`) ? `in.${sim.riskField}` : `v1.${sim.riskField}`) : '';
  return { $line: sim.lineField || 'decisionResult', $risk: risk, $segment: seg, $score: score };
}
const fill = (x: any, t: Record<string, string>) => JSON.parse(Object.entries(t).reduce((s, [k, v]) => s.split(k).join(v), JSON.stringify(x)));
const star = (x: any, k: number) => JSON.parse(JSON.stringify(x).split('v*').join(`v${k}`));

async function simQuery(projectId: string, source: Source, w0: Widget, flt: Filter, user: AuthUser): Promise<Result> {
  if (!source.runId) return { columns: [], rows: [], note: 'Pick a simulation run' };
  const run = await runOf(source.runId, projectId, user);
  const labels = labelsOf(run); const k = labels.length;
  if ((w0.minVersions && k < w0.minVersions) || (w0.maxVersions && k > w0.maxVersions)) return { columns: [], rows: [], hidden: true };
  const cols = (await SR.columnsOf(run.id)).map(c => c.col);
  if (!cols.length) return { columns: [], rows: [], note: 'This run kept no rows for dashboards (it ran before results were kept, or not on the engine)' };
  const t = tokensOf(run, cols);
  let w: Widget = fill(w0, t); const where: Rule[] = fill([...(flt.where || [])], t); const calc: SR.Calc[] = fill(flt.calc || [], t);
  if (w.type === 'swap') {
    const vs = Math.min(Math.max(2, Number(w.vs || 2)), k);
    const r = await SR.query(run.id, { type: 'bar', groupBy: `v${vs}.swap`, measures: [{ agg: 'count' }], where: w.where }, where, calc, labels);
    return { columns: [`${labels[0]} → ${labels[vs - 1]}`, 'Rows'], rows: r.rows.map(x => [x[0], x[1]]) };
  }
  // measures and groups with "v*": one per version (a group by "v*.x" is worked out per version and joined)
  const groupStar = !!w.groupBy?.includes('v*');
  const expandMs = (ms: Measure[]) => ms.flatMap(m => (JSON.stringify(m).includes('v*') && !groupStar ? labels.map((l, i) => ({ ...star(m, i + 1), label: k > 1 ? `${m.label} · ${l}` : m.label, __m: m.label, __v: l } as any)) : [{ ...m, __m: m.label, __v: '' } as any]));
  const ms = expandMs(w.measures?.length ? w.measures : [{ label: 'Rows', agg: 'count' }]);
  if (w.type === 'figures') {
    const r = await SR.query(run.id, { type: 'kpi', measures: ms, where: w.where }, where, calc, labels);
    // one row per figure and version: the dashboard puts versions side by side
    return k > 1 ? { columns: ['Figure', 'Value', 'Version'], rows: ms.map((m: any, i) => [m.__m, r.rows[0]?.[i] as number ?? null, m.__v || labels[0]]) } : { columns: ['Figure', 'Value'], rows: ms.map((m, i) => [m.label, r.rows[0]?.[i] as number ?? null]) };
  }
  if (groupStar) {
    // equal bands for every version (a histogram of the limit, say), else each version's own groups joined
    let range: [number, number] | undefined;
    const numeric = Array.from({ length: k }, (_, i) => w.groupBy!.replace('v*', `v${i + 1}`));
    if (w.bins || w.type === 'dist') {
      // bands over the 1st to 99th percentile of every version's values (a few extreme values would squash the rest);
      // values beyond fall in the first or last band
      const xs: number[] = [];
      for (const c of numeric) { const col = await SR.loadCol(run.id, c); if (col?.kind === 'num') { const step = Math.max(1, Math.floor(col.v.length / 100_000)); for (let i = 0; i < col.v.length; i += step) if (!Number.isNaN(col.v[i])) xs.push(col.v[i]); } }
      if (xs.length) { xs.sort((a, b) => a - b); range = [xs[Math.floor(xs.length * 0.01)], xs[Math.floor(xs.length * 0.99)]]; if (range[1] <= range[0]) range = [xs[0], xs[xs.length - 1]]; }
    }
    const parts = await Promise.all(labels.map((_, i) => SR.query(run.id, { ...star(w, i + 1), type: 'bar', range, bins: w.bins || (range ? 15 : undefined) } as any, where, calc, labels)));
    const keys: string[] = []; const seen = new Set<string>();
    parts.forEach(p => p.rows.forEach(r => { const key = String(r[0]); if (!seen.has(key)) { seen.add(key); keys.push(key); } }));
    if (range) keys.sort((a, b) => Number(a.split(' ')[0].replace(/,/g, '')) - Number(b.split(' ')[0].replace(/,/g, '')));
    const mls = (w.measures?.length ? w.measures : [{ label: 'Rows', agg: 'count' }]);
    return { columns: [w.groupBy!.replace('v*.', ''), ...labels.flatMap(l => mls.map(m => (mls.length > 1 ? `${m.label} · ${l}` : l)))],
      rows: keys.map(key => [key, ...parts.flatMap(p => { const r = p.rows.find(x => String(x[0]) === key); return mls.map((_, j) => (r ? (r[1 + j] as any) : null)); })]) };
  }
  const r = await SR.query(run.id, { type: 'bar', groupBy: w.groupBy, splitBy: w.splitBy, bins: w.bins, measures: ms, where: w.where, limit: w.limit }, where, calc, labels);
  if (!w.groupBy && !w.splitBy) return { columns: ['', ...ms.map(m => m.label)], rows: [['All', ...(r.rows[0] || []).map(v => v as any)]] };
  const rows = r.rows.map(x => ({ g: String(x[0]), s: w.splitBy && w.groupBy ? String(x[1]) : w.splitBy ? String(x[0]) : '', v: x.slice((w.groupBy ? 1 : 0) + (w.splitBy ? 1 : 0)) as (number | null)[] }));
  return shape(w, ms, rows, !!w.groupBy, !!w.splitBy);
}

// ------------------------------------------------------------------------------------------- fields and queries
export async function fields(projectIdOrSlug: string, source: Source, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  if (source.kind === 'simulation') {
    if (!source.runId) return { fields: [], versions: [] };
    const run = await runOf(source.runId, p.id, user); const labels = labelsOf(run);
    const cols = await SR.columnsOf(run.id);
    const lab = (c: string) => c.replace(/^in\./, '').replace(/^v(\d+)\./, (_m, k) => `${labels[Number(k) - 1] || `Version ${k}`} · `);
    const out = cols.map(c => ({ value: c.col, label: lab(c.col), type: c.kind.startsWith('num') ? 'num' : c.kind === 'bool' ? 'bool' : 'text', group: c.col.startsWith('in.') ? 'Input' : 'Answer' }));
    // "every version" fields: one series per version in measures; swap flags for each version against the first
    const every = Array.from(new Set(cols.filter(c => /^v1\./.test(c.col)).map(c => c.col.slice(3)))).map(w => ({ value: `v*.${w}`, label: `Every version · ${w}`, type: cols.find(c => c.col === `v1.${w}`)!.kind.startsWith('num') ? 'num' : cols.find(c => c.col === `v1.${w}`)!.kind === 'bool' ? 'bool' : 'text', group: 'Every version' }));
    const swaps = labels.slice(1).map((l, i) => ({ value: `v${i + 2}.swap`, label: `Swap · ${labels[0]} → ${l}`, type: 'text', group: 'Swaps' }));
    return { fields: [...every, ...out, ...swaps], versions: labels, tokens: tokensOf(run, cols.map(c => c.col)) };
  }
  const src = SOURCES[source.kind]; if (!src) throw new ValidationError('Unknown source');
  return { fields: [...TIMES.map(u => ({ value: `time.${u}`, label: `Time · ${u}`, type: 'time', group: 'Time' })), ...Object.entries(src.fields).map(([value, f]) => ({ value, label: f.label, type: f.type, group: 'Fields' }))] };
}
/** $name in a condition's value takes the variable's chosen values */
function withVars(rules: Rule[] = [], vars: Record<string, string[]> = {}): Rule[] {
  return rules.flatMap(r => {
    const m = typeof r.value === 'string' && r.value.match(/^\$(\w+)$/); if (!m) return [r];
    const v = vars[m[1]]; if (!v || !v.length || v.includes('$__all')) return [];
    return [{ ...r, op: r.op === 'eq' ? 'in' : r.op, value: v }];
  });
}
export async function query(data: { projectId: string; source: Source; widget: Widget; filter?: Filter }, user: AuthUser): Promise<Result> {
  const p = await assertProjectAccess(data.projectId, user);
  const w = { ...data.widget, where: withVars(data.widget.where, data.filter?.vars), measures: (data.widget.measures || []).map(m => ({ ...m, where: withVars(m.where, data.filter?.vars) })) };
  const flt = { ...(data.filter || {}), where: withVars(data.filter?.where, data.filter?.vars) };
  if (w.type === 'text') return { columns: [], rows: [] };
  if (data.source.kind === 'simulation') {
    const r = await simQuery(p.id, data.source, w, flt, user);
    // an earlier run beside this one: the same widget on it, its columns next to these
    if (data.source.compareRunId && !r.hidden && r.columns.length > 1 && w.type !== 'swap') {
      const other = await runOf(data.source.compareRunId, p.id, user);
      const o = await simQuery(p.id, { ...data.source, runId: other.id }, w, flt, user).catch(() => null);
      if (o && o.columns.length > 1) {
        const tag = (c: string) => `${c} · ${other.name}`;
        const keys = Array.from(new Set([...r.rows.map(x => String(x[0])), ...o.rows.map(x => String(x[0]))]));
        return { columns: [r.columns[0], ...r.columns.slice(1), ...o.columns.slice(1).map(tag)], rows: keys.map(k => { const a = r.rows.find(x => String(x[0]) === k); const b = o.rows.find(x => String(x[0]) === k); return [k, ...(a ? a.slice(1) : r.columns.slice(1).map(() => null)), ...(b ? b.slice(1) : o.columns.slice(1).map(() => null))]; }) };
      }
    }
    return r;
  }
  if (!SOURCES[data.source.kind]) throw new ValidationError('Unknown source');
  return sqlQuery(data.source.kind, p.id, w, flt, user);
}
/** values a variable offers: the most common values of a field */
export async function values(data: { projectId: string; source: Source; field: string; filter?: Filter }, user: AuthUser) {
  const r = await query({ ...data, widget: { type: 'chart', title: '', groupBy: data.field, measures: [{ label: 'Rows', agg: 'count' }], limit: 100 } }, user);
  return r.rows.map(x => String(x[0]));
}
/** annotations: audited changes in the range whose action starts with the given words (release, review, …) */
export async function marks(data: { projectId: string; annotations: Annotation[]; from?: string; to?: string }, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user);
  const from = resolveRel(data.from, 'now-30d'), to = resolveRel(data.to, 'now');
  const out: { t: number; text: string }[] = [];
  for (const a of (data.annotations || []).filter(x => !x.hidden && x.action)) {
    const rows: any[] = await prisma.$queryRawUnsafe(`SELECT a."createdAt" AS at, a.action, a.resource FROM audit_logs a JOIN projects p ON p."workspaceId" = a."workspaceId" WHERE p.id = $1 AND a."createdAt" >= $2 AND a."createdAt" < $3 AND a.action ILIKE $4 ORDER BY 1 LIMIT 200`, p.id, from, to, `${a.action}%`);
    rows.forEach(r => out.push({ t: +new Date(r.at), text: `${a.name}: ${r.action}` }));
  }
  return out;
}

// ------------------------------------------------------------------------------------------- dashboards
const view = (d: any) => ({ id: d.id, name: d.name, shared: d.shared, template: d.template, owner: d.owner, topicId: d.topicId, source: d.source, tags: d.tags || [], pins: d.pins || {},
  ...(d.spec || {}), updatedAt: d.updatedAt });
export async function list(projectIdOrSlug: string, user: AuthUser, o: { topicId?: string; kind?: string } = {}) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  const rows = await prisma.dashboard.findMany({ where: { projectId: p.id, OR: [{ owner: who(user) }, { shared: true }] }, orderBy: { updatedAt: 'desc' } });
  const may = await mayViewIds('topic', rows.map(d => d.topicId), user);        // one made for a product is for whoever may view it
  return rows.filter(d => !d.topicId || d.owner === who(user) || may(d.topicId)).map(view).filter(d => (!o.kind || d.source?.kind === o.kind) && (!o.topicId || !d.topicId || d.topicId === o.topicId));
}
export async function get(id: string, user: AuthUser) {
  if (id.startsWith('starter:')) { const s = STARTERS.find(x => x.id === id); if (!s) throw new NotFoundError('Dashboard'); return s; }
  const d = await prisma.dashboard.findUnique({ where: { id } }); if (!d) throw new NotFoundError('Dashboard');
  await assertProjectAccess(d.projectId, user);
  if (!d.shared && d.owner !== who(user)) throw new NotFoundError('Dashboard');
  if (d.topicId && d.owner !== who(user)) await assertViewItem('topic', d.topicId, user);
  return view(d);
}
/**
 * For notes that link to a dashboard: the ones this person may open, as `get` decides. `figures`: they may read the figures of a report in the
 * note itself. Those are what the owner sees, so only the owner and people from whom nothing in the project is hidden do.
 */
export async function openTo(ids: string[], user: AuthUser): Promise<Map<string, { figures: boolean }>> {
  const rows = await prisma.dashboard.findMany({ where: { id: { in: ids } } }); const may = await mayViewIds('topic', rows.map(d => d.topicId), user);
  const all = new Map(await Promise.all(Array.from(new Set(rows.map(d => d.projectId))).map(async p => [p, !(await runEyes([p], user)).hidden.length] as const)));
  return new Map(rows.filter(d => d.owner === who(user) || (d.shared && (!d.topicId || may(d.topicId)))).map(d => [d.id, { figures: d.owner === who(user) || all.get(d.projectId)! }]));
}
/** the next time a report is due after `from`: the set time is Thailand time (UTC+7) */
export const nextReport = (r?: Report, from = new Date()): Date | null => {
  if (!r?.enabled) return null;
  const [h, m] = String(r.at || '08:00').split(':').map(Number); const TZ = 7 * 36e5;
  const local = new Date(+from + TZ);
  for (let i = 0; i < 400; i++) {
    const d = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + i, h || 0, m || 0));
    const ok = r.every === 'daily' || (r.every === 'weekly' && d.getUTCDay() === Number(r.weekday ?? 1)) || (r.every === 'monthly' && d.getUTCDate() === Number(r.day ?? 1));
    const utc = new Date(+d - TZ);
    if (ok && utc > from) return utc;
  }
  return null;
};
export async function save(data: any, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user, 'write');
  const name = String(data.name || '').trim(); if (!name) throw new ValidationError('Name the dashboard');
  const source: Source = data.source; if (!source?.kind || !(source.kind === 'simulation' || SOURCES[source.kind])) throw new ValidationError('Pick what the dashboard shows');
  const spec: Spec = { widgets: (data.widgets || []).slice(0, 60), where: data.where || [], from: data.from, to: data.to, refresh: data.refresh, variables: data.variables || [], annotations: data.annotations || [], report: data.report, calc: data.calc || [] };
  const row = { name, shared: !!data.shared, template: !!data.template, topicId: data.topicId || null, source: (data.template ? { ...source, runId: undefined, compareRunId: undefined } : source) as any, spec: spec as any, pins: data.pins || {}, tags: (data.tags || []).map(String).slice(0, 20), reportNext: nextReport(spec.report) };
  if (data.id && !String(data.id).startsWith('starter:')) {
    const d = await prisma.dashboard.findUnique({ where: { id: data.id } }); if (!d || d.projectId !== p.id) throw new NotFoundError('Dashboard');
    if (d.owner !== who(user) && !d.shared) throw new NotFoundError('Dashboard');
    return view(await prisma.dashboard.update({ where: { id: d.id }, data: row }));
  }
  return view(await prisma.dashboard.create({ data: { ...row, projectId: p.id, owner: who(user) } }));
}
export async function remove(id: string, user: AuthUser) {
  const d = await prisma.dashboard.findUnique({ where: { id } }); if (!d) throw new NotFoundError('Dashboard');
  await assertProjectAccess(d.projectId, user, 'write');
  if (d.owner !== who(user)) throw new ValidationError('Only the person who made a dashboard removes it');
  await prisma.dashboard.delete({ where: { id } });
  return { removed: id, name: d.name, restore: view(d) };
}
export async function pinned(projectIdOrSlug: string, user: AuthUser) {
  return (await list(projectIdOrSlug, user)).filter(d => d.pins?.nav || d.pins?.home).map(d => ({ id: d.id, name: d.name, pins: d.pins }));
}
/** dashboards pinned to Home, in every project the person can open */
export async function home(user: AuthUser) {
  const rows = await prisma.dashboard.findMany({ where: { OR: [{ owner: who(user) }, { shared: true }], pins: { path: ['home'], equals: true } }, orderBy: { updatedAt: 'desc' }, take: 30 });
  const out: any[] = [];
  for (const d of rows) { try { const p = await assertProjectAccess(d.projectId, user); if (d.topicId && d.owner !== who(user)) await assertViewItem('topic', d.topicId, user); out.push({ id: d.id, name: d.name, projectId: d.projectId, project: p.name }); } catch { /* not this person's project or product */ } }
  return out;
}
/** the dashboard last opened in a scope (a product's simulation results): the default next time */
export async function pref(scope: string, user: AuthUser, set?: string) {
  if (set) { await prisma.dashboardPref.upsert({ where: { userId_scope: { userId: user.userId, scope } }, create: { userId: user.userId, scope, dashboardId: set }, update: { dashboardId: set } }); return { scope, dashboardId: set }; }
  const r = await prisma.dashboardPref.findUnique({ where: { userId_scope: { userId: user.userId, scope } } });
  return { scope, dashboardId: r?.dashboardId || null };
}

// ------------------------------------------------------------------------------------------- export
export async function exportXlsx(data: { projectId: string; dashboard: any; filter?: Filter }, user: AuthUser) {
  await assertProjectAccess(data.projectId, user);
  const ExcelJS = (await import('exceljs')).default; const wb = new ExcelJS.Workbook();
  for (const [i, w] of (data.dashboard.widgets || []).entries()) {
    if (w.type === 'text') continue;
    const r = await query({ projectId: data.projectId, source: data.dashboard.source, widget: w, filter: data.filter }, user).catch((e: any) => ({ columns: ['Error'], rows: [[String(e?.message || e)]] } as Result));
    if (r.hidden) continue;
    const ws = wb.addWorksheet(`${i + 1} ${w.title || w.type}`.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '));
    ws.addRow(r.columns).font = { bold: true }; r.rows.forEach(x => ws.addRow(x)); ws.columns.forEach(c => { c.width = 18; });
  }
  if (!wb.worksheets.length) wb.addWorksheet('Empty');
  const buf = await wb.xlsx.writeBuffer();
  return { fileName: `${String(data.dashboard.name || 'dashboard').replace(/[^\w .-]+/g, ' ')}.xlsx`, base64: Buffer.from(buf as ArrayBuffer).toString('base64') };
}

// ------------------------------------------------------------------------------------------- scheduled reports
// A dashboard with a report gets its figures written as a note in the team's inbox (Monitor notifications) at the
// time set. Each copy of the API checks once a minute; a report is taken by moving its next time (one copy wins).
export async function reportText(d: any, user: AuthUser): Promise<string> {
  const lines: string[] = [];
  for (const w of d.widgets || []) {
    if (!['figures', 'chart', 'pivot'].includes(w.type)) continue;
    const r = await query({ projectId: d.projectId, source: d.source, widget: w, filter: { from: d.from, to: d.to, where: d.where } }, user).catch(() => null);
    if (!r || r.hidden || !r.rows.length) continue;
    lines.push(w.title);
    for (const row of r.rows.slice(0, 8)) lines.push(`  ${row.map(v => (typeof v === 'number' ? (Math.abs(v) < 1 && v !== 0 ? `${(v * 100).toFixed(1)}%` : Math.round(v * 100) / 100) : v ?? '—')).join(' · ')}`);
  }
  return lines.join('\n') || 'No figures in this period';
}
/** `user`: the person who asked; none when the schedule sends it. The figures are always the owner's: the inbox shows them to nobody who sees less (openTo). */
export async function sendReport(id: string, user?: AuthUser) {
  const d = await prisma.dashboard.findUnique({ where: { id } }); if (!d) throw new NotFoundError('Dashboard');
  if (user) await get(id, user);
  const proj = await prisma.project.findUnique({ where: { id: d.projectId } }); if (!proj) return;
  const owner = await prisma.user.findFirst({ where: { email: d.owner || '' } });
  const actor: AuthUser = { userId: owner?.id || '__system__', email: d.owner || 'report', tenantId: '*', roles: ['OWNER'] } as any;
  const body = await reportText({ ...view(d), projectId: d.projectId }, actor);
  await prisma.monitorNotification.create({ data: { workspaceId: proj.workspaceId, title: `Dashboard report: ${d.name}`, body, href: `/p/${d.projectId}/dashboards/${d.id}` } });
  const spec: any = d.spec || {};
  await prisma.dashboard.update({ where: { id }, data: { spec: { ...spec, report: { ...(spec.report || {}), lastSent: new Date().toISOString() } } as any } });
  return { sent: true };
}
async function dueReports() {
  const due = await prisma.dashboard.findMany({ where: { reportNext: { lte: new Date() } }, take: 20 });
  for (const d of due) {
    const spec: any = d.spec || {}; const next = nextReport(spec.report, new Date(Math.max(Date.now(), +d.reportNext! + 1000)));
    const won = await prisma.dashboard.updateMany({ where: { id: d.id, reportNext: d.reportNext }, data: { reportNext: next } });
    if (won.count) await sendReport(d.id).catch((e: any) => console.error('[dashboards] report', d.id, e?.message || e));
  }
}
if (!process.env.JEST_WORKER_ID) { const t = setInterval(() => { dueReports().catch(() => {}); }, 60_000); t.unref?.(); }

// ------------------------------------------------------------------------------------------- starter templates
const yes = (f: string): Rule => ({ field: f, op: 'eq', value: 'Yes' });
export const STARTERS: any[] = [
  { id: 'starter:sim-overview', name: 'Simulation overview', starter: true, source: { kind: 'simulation' }, for: 'single', widgets: [
    { id: 'f1', type: 'figures', title: 'Key figures', measures: [{ label: 'Rows', agg: 'count' }, { label: 'Approval rate', agg: 'rate', field: 'v1.approved' }, { label: 'Average limit (approved)', agg: 'avg', field: 'v1.$line', where: [yes('v1.approved')] }, { label: 'Expected bad rate (approved)', agg: 'avg', field: '$risk', where: [yes('v1.approved')] }], pos: { x: 0, y: 0, w: 8, h: 8 } },
    { id: 'c1', type: 'chart', chart: 'bars', title: 'Approval rate by $segment', groupBy: '$segment', measures: [{ label: 'Approval rate', agg: 'rate', field: 'v1.approved' }], pos: { x: 8, y: 0, w: 16, h: 8 } },
    { id: 'c2', type: 'chart', chart: 'bars', title: 'Reason mix (top reason)', groupBy: 'v1.reason', limit: 12, measures: [{ label: 'Rows', agg: 'count' }], pos: { x: 0, y: 8, w: 12, h: 8 } },
    { id: 'c3', type: 'chart', chart: 'bars', title: 'Distribution of $score', groupBy: '$score', bins: 15, measures: [{ label: 'Rows', agg: 'count' }, { label: 'Approved', agg: 'count', where: [yes('v1.approved')] }], pos: { x: 12, y: 8, w: 12, h: 8 } },
    { id: 'c4', type: 'chart', chart: 'bars', title: 'Limit of approved', groupBy: 'v1.$line', bins: 15, measures: [{ label: 'Approved', agg: 'count', where: [yes('v1.approved')] }], pos: { x: 0, y: 16, w: 24, h: 8 } },
  ] },
  { id: 'starter:sim-compare', name: 'Simulation compare', starter: true, source: { kind: 'simulation' }, for: 'compare', widgets: [
    { id: 'f1', type: 'figures', title: 'Key figures', measures: [{ label: 'Approval rate', agg: 'rate', field: 'v*.approved' }, { label: 'Average limit (approved)', agg: 'avg', field: 'v*.$line', where: [yes('v*.approved')] }, { label: 'Expected bad rate (approved)', agg: 'avg', field: '$risk', where: [yes('v*.approved')] }], pos: { x: 0, y: 0, w: 10, h: 10 } },
    { id: 's1', type: 'swap', title: 'Swap matrix', vs: 2, minVersions: 2, pos: { x: 10, y: 0, w: 14, h: 10 } },
    { id: 'c1', type: 'chart', chart: 'bars', title: 'Approval rate by $segment', groupBy: '$segment', measures: [{ label: 'Approval rate', agg: 'rate', field: 'v*.approved' }], pos: { x: 0, y: 10, w: 24, h: 8 } },
    { id: 'd1', type: 'dist', title: 'Limit of approved, each version', groupBy: 'v*.$line', bins: 15, measures: [{ label: 'Approved', agg: 'count', where: [yes('v*.approved')] }], pos: { x: 0, y: 18, w: 12, h: 8 } },
    { id: 'd2', type: 'chart', chart: 'bars', title: 'Distribution of $score (approved)', groupBy: '$score', bins: 15, measures: [{ label: 'Approved', agg: 'count', where: [yes('v*.approved')] }], pos: { x: 12, y: 18, w: 12, h: 8 } },
    { id: 'c2', type: 'chart', chart: 'bars', title: 'Reason mix (top reason)', groupBy: 'v*.reason', limit: 12, measures: [{ label: 'Rows', agg: 'count' }], pos: { x: 0, y: 26, w: 24, h: 8 } },
  ] },
  { id: 'starter:live', name: 'Live decisions overview', starter: true, source: { kind: 'decisions' }, from: 'now-24h', to: 'now', widgets: [
    { id: 'f1', type: 'figures', title: 'Key figures', compare: true, measures: [{ label: 'Decisions', agg: 'count' }, { label: 'Error rate', agg: 'rate', field: 'error' }, { label: 'Median time (ms)', agg: 'median', field: 'ms' }, { label: '90th percentile time (ms)', agg: 'p90', field: 'ms' }], pos: { x: 0, y: 0, w: 8, h: 8 } },
    { id: 'c1', type: 'chart', chart: 'bars', title: 'Decisions by hour and outcome', groupBy: 'time.hour', splitBy: 'outcome', measures: [{ label: 'Decisions', agg: 'count' }], limit: 200, pos: { x: 8, y: 0, w: 16, h: 8 } },
    { id: 'c2', type: 'chart', chart: 'bars', title: 'Top reasons', groupBy: 'reason', limit: 12, measures: [{ label: 'Decisions', agg: 'count' }], pos: { x: 0, y: 8, w: 12, h: 8 } },
    { id: 'c3', type: 'chart', chart: 'lines', title: 'Time taken by hour', groupBy: 'time.hour', limit: 200, measures: [{ label: 'Median ms', agg: 'median', field: 'ms' }, { label: '90th percentile ms', agg: 'p90', field: 'ms' }], pos: { x: 12, y: 8, w: 12, h: 8 } },
    { id: 's1', type: 'stream', title: 'Decision stream', limit: 50, pos: { x: 0, y: 16, w: 24, h: 10 } },
  ] },
  { id: 'starter:drift', name: 'Model drift', starter: true, source: { kind: 'outcomes' }, from: 'now-90d', to: 'now', widgets: [
    { id: 'f1', type: 'figures', title: 'Outcomes known', compare: true, measures: [{ label: 'Outcomes', agg: 'count' }, { label: 'Bad rate', agg: 'rate', field: 'bad' }], pos: { x: 0, y: 0, w: 8, h: 8 } },
    { id: 'c1', type: 'chart', chart: 'lines', title: 'Bad rate by week', groupBy: 'time.week', limit: 200, measures: [{ label: 'Bad rate', agg: 'rate', field: 'bad' }], pos: { x: 8, y: 0, w: 16, h: 8 } },
    { id: 'p1', type: 'pivot', title: 'Bad outcomes by score band and week', groupBy: 'scorebin', splitBy: 'time.week', measures: [{ label: 'Bad', agg: 'count', where: [yes('bad')] }], pos: { x: 0, y: 8, w: 24, h: 8 } },
  ] },
  { id: 'starter:changes', name: 'Approvals and releases', starter: true, source: { kind: 'changes' }, from: 'now-30d', to: 'now', widgets: [
    { id: 'f1', type: 'figures', title: 'Changes', compare: true, measures: [{ label: 'Changes', agg: 'count' }, { label: 'Approvals asked', agg: 'count', where: [{ field: 'action', op: 'eq', value: 'review.pending' }] }, { label: 'Approved', agg: 'count', where: [{ field: 'action', op: 'eq', value: 'review.approved' }] }], pos: { x: 0, y: 0, w: 8, h: 8 } },
    { id: 'c1', type: 'chart', chart: 'bars', title: 'Changes by day and area', groupBy: 'time.day', splitBy: 'area', limit: 200, measures: [{ label: 'Changes', agg: 'count' }], pos: { x: 8, y: 0, w: 16, h: 8 } },
    { id: 't1', type: 'chart', chart: 'table', title: 'Who changed what', groupBy: 'person', splitBy: 'area', measures: [{ label: 'Changes', agg: 'count' }], pos: { x: 0, y: 8, w: 24, h: 8 } },
  ] },
];
export const templates = (kind?: string) => STARTERS.filter(s => !kind || s.source.kind === kind);
